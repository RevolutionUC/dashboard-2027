import { NextRequest, NextResponse } from "next/server";
import { getAccessInfo } from "@/lib/auth";
import {
    getTemplateById,
    renderTemplateToHtml,
    renderTemplateToText,
} from "@/lib/templates";
import { getFromAddress, getResend, sendBatchWithRetry } from "@/lib/resend";
import { chunk, db, fetchAll, must, now } from "@/lib/db";
import type { Enums } from "@/lib/db/types";
import { randomBytes, randomUUID } from "crypto";

// Batch sends take several Resend calls; allow up to 60s on serverless hosts.
export const maxDuration = 60;

type RecipientType = "all" | "status" | "specific" | "specific-judges" | "judges";

interface SendEmailRequest {
    templateId: string;
    recipientType: RecipientType;
    status?: string;
    specificEmails?: string[];
    sendId?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SKIPPED_ERROR =
    "Skipped: this batch was already sent with different content in the last 24 hours (an earlier attempt), or the recipient list has changed since then";

// Templates that use per-recipient confirmation URLs
const CONFIRM_ATTENDANCE_ID = "confirm-attendance";
const JUDGE_PORTAL_LINK_ID = "judge-portal-link";

// Resend allows at most 100 emails per batch request.
const BATCH_SIZE = 100;
// Pause between batch requests to stay under Resend's per-second rate limit.
// Retries of a failed batch are handled by sendBatchWithRetry (lib/resend.ts).
const BATCH_DELAY_MS = 600;
// Time budget, measured from the start of the request, so the route returns a
// normal response before the host kills it at maxDuration:
// no new batch starts after NEW_BATCH_CUTOFF_MS, and no Resend call (including
// retries) runs past SEND_DEADLINE_MS, leaving a few seconds to respond.
const NEW_BATCH_CUTOFF_MS = (maxDuration - 15) * 1000;
const SEND_DEADLINE_MS = (maxDuration - 5) * 1000;
// Abort a single Resend call after this long without a response.
const ATTEMPT_TIMEOUT_MS = 15_000;

type RecipientVars = {
    firstName: string;
    yesUrl?: string;
    noUrl?: string;
    portalUrl?: string;
};

// The template is rendered once with these tokens, then each recipient's
// values are substituted in. Tokens are upper-case so upper-casing by the
// plain-text renderer leaves them unchanged.
const PLACEHOLDERS: Record<keyof RecipientVars, string> = {
    firstName: "__RUC_FIRSTNAME__",
    yesUrl: "__RUC_YESURL__",
    noUrl: "__RUC_NOURL__",
    portalUrl: "__RUC_PORTALURL__",
};
const PLACEHOLDER_KEYS = Object.keys(PLACEHOLDERS) as (keyof RecipientVars)[];
const PLACEHOLDER_PATTERN = new RegExp(
    Object.values(PLACEHOLDERS).join("|"),
    "g",
);
// Matches anything that looks like a placeholder, including mangled ones
const ANY_PLACEHOLDER_PATTERN = /__ruc_[a-z0-9_]*?__/gi;

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function fillPlaceholders(
    content: string,
    vars: RecipientVars,
    escape: boolean,
): string {
    return content.replace(PLACEHOLDER_PATTERN, (token) => {
        const key = PLACEHOLDER_KEYS.find((k) => PLACEHOLDERS[k] === token);
        const value = (key && vars[key]) ?? "";
        return escape ? escapeHtml(value) : value;
    });
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Turn off each participant's old confirm links, keeping only the new link
 * we just emailed them.
 *
 * Only call this for people whose email Resend accepted. If someone's email
 * failed, was skipped or timed out, their old link keeps working, so they can
 * still RSVP.
 *
 * Errors are logged, not thrown, because the emails have already been sent.
 */
async function retireOldConfirmTokens(
    participantIds: string[],
    newTokenByParticipant: Map<string, string>,
): Promise<void> {
    if (participantIds.length === 0) return;
    const usedAt = now();
    // Filters go in the URL, so keep each request's ID + token lists small.
    for (const ids of chunk(participantIds, 50)) {
        const keepTokens = ids
            .map((id) => newTokenByParticipant.get(id))
            .filter((token): token is string => !!token);
        try {
            let query = db
                .from("confirm_tokens")
                .update({ used_at: usedAt })
                .in("participant_id", ids)
                .is("used_at", null);
            if (keepTokens.length > 0) {
                // Tokens are base64url, so they need no quoting inside the list.
                query = query.not("token", "in", `(${keepTokens.join(",")})`);
            }
            must(await query);
        } catch (error) {
            console.error("Failed to retire old confirm tokens:", { participantIds: ids, error });
        }
    }
}

export async function POST(request: NextRequest) {
    const requestStart = Date.now();
    try {
        const sessionInfo = await getAccessInfo();

        if (!sessionInfo) {
            return NextResponse.json(
                { error: "Unauthorized" },
                { status: 401 },
            );
        }

        const { dashboardRole } = sessionInfo;

        // Block organizers from sending emails
        if (dashboardRole === "organizer") {
            return NextResponse.json(
                { error: "Forbidden - insufficient permissions" },
                { status: 403 },
            );
        }

        if (!sessionInfo.isApproved) {
            return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        const {
            templateId,
            recipientType,
            status,
            specificEmails,
            sendId: requestedSendId,
        }: SendEmailRequest = await request.json();

        // Validate request
        if (!templateId) {
            return NextResponse.json(
                { error: "Template ID is required" },
                { status: 400 },
            );
        }

        if (!recipientType) {
            return NextResponse.json(
                { error: "Recipient type is required" },
                { status: 400 },
            );
        }

        if (recipientType === "status" && !status) {
            return NextResponse.json(
                { error: "Status is required when filtering by status" },
                { status: 400 },
            );
        }

        if (
            recipientType === "specific" &&
            (!specificEmails || specificEmails.length === 0)
        ) {
            return NextResponse.json(
                {
                    error: "At least one email is required for specific recipients",
                },
                { status: 400 },
            );
        }

        const resend = getResend();
        if (!resend) {
            return NextResponse.json(
                { error: "Resend configuration is missing" },
                { status: 500 },
            );
        }

        let recipients: string[] = [];
        const participantMap = new Map<string, { firstName: string; userId: string }>();

        try {
            const PARTICIPANT_RECIPIENT_COLUMNS = "email,firstName:first_name,userId:user_id";
            const JUDGE_RECIPIENT_COLUMNS = "email,name,id";

            if (recipientType === "all") {
                const allParticipants = await fetchAll(() =>
                    db.from("participants").select(PARTICIPANT_RECIPIENT_COLUMNS).order("user_id"),
                );
                for (const p of allParticipants) {
                    participantMap.set(p.email, { firstName: p.firstName, userId: p.userId });
                }
                recipients = allParticipants.map((p) => p.email);
            } else if (recipientType === "status") {
                const statusParticipants = await fetchAll(() =>
                    db
                        .from("participants")
                        .select(PARTICIPANT_RECIPIENT_COLUMNS)
                        .eq("status", status as Enums<"participant_status">)
                        .order("user_id"),
                );
                for (const p of statusParticipants) {
                    participantMap.set(p.email, { firstName: p.firstName, userId: p.userId });
                }
                recipients = statusParticipants.map((p) => p.email);
            } else if (recipientType === "specific") {
                const knownParticipants = (
                    await Promise.all(
                        chunk(specificEmails ?? []).map(async (emails) =>
                            must(await db.from("participants").select(PARTICIPANT_RECIPIENT_COLUMNS).in("email", emails)),
                        ),
                    )
                ).flat();
                for (const p of knownParticipants) {
                    participantMap.set(p.email, { firstName: p.firstName, userId: p.userId });
                }
                recipients = specificEmails || [];
            } else if (recipientType === "specific-judges") {
                const knownJudges = (
                    await Promise.all(
                        chunk(specificEmails ?? []).map(async (emails) =>
                            must(await db.from("judges").select(JUDGE_RECIPIENT_COLUMNS).in("email", emails)),
                        ),
                    )
                ).flat();
                for (const j of knownJudges) {
                    participantMap.set(j.email, { firstName: j.name, userId: j.id });
                }
                recipients = specificEmails || [];

                const foundEmails = new Set(knownJudges.map((j) => j.email));
                const notFoundEmails = (specificEmails ?? []).filter(
                    (email) => !foundEmails.has(email),
                );
                if (notFoundEmails.length > 0) {
                    return NextResponse.json(
                        { error: `Judge email(s) not found: ${notFoundEmails.join(", ")}` },
                        { status: 400 },
                    );
                }
            } else if (recipientType === "judges") {
                const allJudges = await fetchAll(() =>
                    db.from("judges").select(JUDGE_RECIPIENT_COLUMNS).order("id"),
                );
                for (const j of allJudges) {
                    participantMap.set(j.email, { firstName: j.name, userId: j.id });
                }
                recipients = allJudges.map((j) => j.email);
            }
        } catch (dbError) {
            console.error("Database query error:", dbError);
            return NextResponse.json(
                { error: "Failed to fetch recipients from database" },
                { status: 500 },
            );
        }

        const seenEmails = new Set<string>();
        let duplicateCount = 0;
        recipients = recipients.filter((email) => {
            const key = email.toLowerCase();
            if (seenEmails.has(key)) {
                duplicateCount++;
                return false;
            }
            seenEmails.add(key);
            return true;
        });

        if (recipients.length === 0) {
            return NextResponse.json(
                { error: "No recipients found matching the criteria" },
                { status: 400 },
            );
        }

        // Verify template exists
        const template = getTemplateById(templateId);
        if (!template) {
            return NextResponse.json(
                { error: "Template not found" },
                { status: 404 },
            );
        }

        // Reject templates whose required props cannot be satisfied by this route
        if (template.requiredProps && template.requiredProps.length > 0) {
            const providedProps: Record<string, unknown> = {
                firstName: true,
                ...(templateId === CONFIRM_ATTENDANCE_ID && {
                    yesConfirmationUrl: true,
                    noConfirmationUrl: true,
                }),
                ...(templateId === JUDGE_PORTAL_LINK_ID && (recipientType === "judges" || recipientType === "specific-judges") && {
                    portalUrl: true,
                }),
            };
            const unsatisfied = template.requiredProps.filter(
                (prop) => !(prop in providedProps) || !providedProps[prop],
            );
            if (unsatisfied.length > 0) {
                return NextResponse.json(
                    { error: `Template requires props that are not provided: ${unsatisfied.join(", ")}` },
                    { status: 400 },
                );
            }
        }

        const failedRecipients: { email: string; error: string }[] = [];

        // Validate email addresses
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const invalidEmails = recipients.filter(
            (email) => !emailRegex.test(email),
        );
        if (invalidEmails.length === recipients.length) {
            return NextResponse.json(
                {
                    error: `Invalid email addresses: ${invalidEmails.join(", ")}`,
                },
                { status: 400 },
            );
        }
        if (invalidEmails.length > 0) {
            console.warn(`Skipping ${invalidEmails.length} invalid email address(es):`, invalidEmails);
            failedRecipients.push(
                ...invalidEmails.map((email) => ({ email, error: "Invalid email address" })),
            );
            recipients = recipients.filter((email) => emailRegex.test(email));
        }
        const requestedCount = recipients.length + invalidEmails.length;

        const emailSubject = template.subject;
        const isConfirmAttendance = templateId === CONFIRM_ATTENDANCE_ID;
        const isJudgePortalLink = templateId === JUDGE_PORTAL_LINK_ID;
        const baseUrl = "https://revolutionuc.com";

        const templateProps: Record<string, string | boolean | undefined> = {
            firstName: PLACEHOLDERS.firstName,
            ...(isConfirmAttendance && {
                yesConfirmationUrl: PLACEHOLDERS.yesUrl,
                noConfirmationUrl: PLACEHOLDERS.noUrl,
            }),
            ...(isJudgePortalLink && {
                portalUrl: PLACEHOLDERS.portalUrl,
            }),
        };

        const [html, text] = await Promise.all([
            renderTemplateToHtml(templateId, templateProps),
            renderTemplateToText(templateId, templateProps),
        ]);

        if (!html || !text) {
            return NextResponse.json(
                { error: "Failed to render email template" },
                { status: 500 },
            );
        }

        const knownTokens = new Set(Object.values(PLACEHOLDERS));
        const mangledTokens = Array.from(
            new Set(
                [...html.matchAll(ANY_PLACEHOLDER_PATTERN), ...text.matchAll(ANY_PLACEHOLDER_PATTERN)]
                    .map((match) => match[0])
                    .filter((token) => !knownTokens.has(token)),
            ),
        );
        if (mangledTokens.length > 0) {
            console.error("Template rendered with altered placeholders:", {
                templateId,
                mangledTokens,
            });
            return NextResponse.json(
                { error: "Failed to personalize email template" },
                { status: 500 },
            );
        }

        // Create new confirm-attendance tokens only once the template has
        // rendered, so a render failure leaves everyone's existing link alone.
        // Old tokens are NOT retired here: that happens per batch, only for
        // recipients whose new email Resend accepted (retireOldConfirmTokens).
        const tokenMap = new Map<string, string>(); // participantId → new token
        if (isConfirmAttendance && participantMap.size > 0) {
            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() + 7);

            const newTokens = Array.from(participantMap.entries()).map(([email, p]) => ({
                token: randomBytes(32).toString("base64url"),
                participant_id: p.userId,
                email,
                expires_at: expiresAt.toISOString(),
            }));

            const inserted = must(
                await db
                    .from("confirm_tokens")
                    .insert(newTokens)
                    .select("token,participant_id"),
            );

            for (const row of inserted) {
                tokenMap.set(row.participant_id, row.token);
            }
        }

        const judgingPortalUrl =
            process.env.NEXT_PUBLIC_JUDGING_PORTAL_URL ||
            "https://dashboard.revolutionuc.com/judgingportal";
        const recipientVariables: Record<string, RecipientVars> = {};
        for (const email of recipients) {
            const participant = participantMap.get(email);
            const vars: RecipientVars = {
                firstName: participant?.firstName?.trim() || "Hacker",
            };
            if (isConfirmAttendance) {
                const confirmToken = participant
                    ? tokenMap.get(participant.userId)
                    : undefined;
                if (confirmToken) {
                    vars.yesUrl = `${baseUrl}/confirm?token=${confirmToken}&response=yes`;
                    vars.noUrl = `${baseUrl}/confirm?token=${confirmToken}&response=no`;
                } else {
                    vars.yesUrl = `${baseUrl}/confirm?response=yes`;
                    vars.noUrl = `${baseUrl}/confirm?response=no`;
                }
            }
            if (isJudgePortalLink) {
                vars.portalUrl = participant?.userId
                    ? `${judgingPortalUrl}/${participant.userId}`
                    : judgingPortalUrl;
            }
            recipientVariables[email] = vars;
        }

        const fromEmail = getFromAddress();
        // The page reuses sendId on re-sends so Resend won't deliver a batch twice
        const sendId =
            typeof requestedSendId === "string" && UUID_PATTERN.test(requestedSendId)
                ? requestedSendId
                : randomUUID();
        const skippedRecipients: { email: string; error: string }[] = [];
        const results: {
            batch: number;
            count: number;
            sentCount: number;
            success: boolean;
            skipped?: boolean;
            messageIds?: string[];
            error?: string;
        }[] = [];
        // Set when Resend returns an account-level error (quota, API key) that
        // would fail every remaining batch; those batches are skipped, not sent.
        let stopReason: string | undefined;
        // Recipients a re-send could still reach (failed or stopped batches).
        // Invalid, rejected and skipped recipients would fail the same way again.
        let retryableCount = 0;

        for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
            const batchNumber = Math.floor(i / BATCH_SIZE) + 1;
            const batch = recipients.slice(i, i + BATCH_SIZE);

            const elapsedMs = Date.now() - requestStart;
            if (!stopReason && elapsedMs > NEW_BATCH_CUTOFF_MS) {
                stopReason = `server time limit reached after ${Math.round(elapsedMs / 1000)}s; re-send to the remaining addresses`;
                console.error(`Stopping bulk send before batch ${batchNumber}: ${stopReason}`);
            }

            if (stopReason) {
                const skipError = `Not sent: stopped after ${stopReason}`;
                failedRecipients.push(...batch.map((email) => ({ email, error: skipError })));
                retryableCount += batch.length;
                results.push({
                    batch: batchNumber,
                    count: batch.length,
                    sentCount: 0,
                    success: false,
                    error: skipError,
                });
                continue;
            }

            const emails = batch.map((email) => {
                const vars = recipientVariables[email] ?? { firstName: "Hacker" };
                return {
                    from: fromEmail,
                    to: [email],
                    subject: emailSubject,
                    html: fillPlaceholders(html, vars, true),
                    text: fillPlaceholders(text, vars, false),
                };
            });

            const outcome = await sendBatchWithRetry(resend, emails, `${sendId}-${batchNumber}`, {
                attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
                deadline: requestStart + SEND_DEADLINE_MS,
            });

            if (outcome.ok) {
                const rejected = outcome.rejected.map((entry) => ({
                    email: batch[entry.index] ?? `(batch index ${entry.index})`,
                    error: entry.message,
                }));
                const sentCount = batch.length - rejected.length;

                if (isConfirmAttendance) {
                    const rejectedEmails = new Set(rejected.map((r) => r.email));
                    const acceptedParticipantIds = batch
                        .filter((email) => !rejectedEmails.has(email))
                        .map((email) => participantMap.get(email)?.userId)
                        .filter((id): id is string => !!id && tokenMap.has(id));
                    await retireOldConfirmTokens(acceptedParticipantIds, tokenMap);
                }
                if (rejected.length > 0) {
                    console.error(
                        `Batch ${batchNumber}: ${rejected.length} email(s) rejected:`,
                        rejected,
                    );
                    failedRecipients.push(...rejected);
                }
                console.log(
                    `Batch ${batchNumber} sent (${sentCount}/${batch.length} recipients)`,
                );
                results.push({
                    batch: batchNumber,
                    count: batch.length,
                    sentCount,
                    success: rejected.length === 0,
                    messageIds: outcome.messageIds,
                });
            } else if (outcome.keyReused) {
                // Keep old confirm tokens: the earlier email's links must still work
                console.warn(`Batch ${batchNumber} skipped:`, outcome.error);
                skippedRecipients.push(
                    ...batch.map((email) => ({ email, error: SKIPPED_ERROR })),
                );
                results.push({
                    batch: batchNumber,
                    count: batch.length,
                    sentCount: 0,
                    success: false,
                    skipped: true,
                    error: outcome.error,
                });
            } else {
                console.error(`Batch ${batchNumber} failed:`, outcome.error);
                failedRecipients.push(
                    ...batch.map((email) => ({ email, error: outcome.error })),
                );
                retryableCount += batch.length;
                results.push({
                    batch: batchNumber,
                    count: batch.length,
                    sentCount: 0,
                    success: false,
                    error: outcome.error,
                });
                if (outcome.stop) {
                    stopReason = outcome.error;
                    console.error(`Stopping bulk send after batch ${batchNumber}: ${stopReason}`);
                }
            }

            if (!stopReason && i + BATCH_SIZE < recipients.length) {
                await sleep(BATCH_DELAY_MS);
            }
        }

        console.log("Email batch completed:", {
            templateId,
            recipientType,
            status: recipientType === "status" ? status : undefined,
            recipientCount: requestedCount,
            invalidCount: invalidEmails.length,
            duplicateCount,
            sendId,
            skippedCount: skippedRecipients.length,
            sentBy: "authenticated-user",
            stopReason,
            results,
        });

        const failedCount = failedRecipients.length;
        const skippedCount = skippedRecipients.length;
        const successCount = requestedCount - failedCount - skippedCount;
        const duplicateNote =
            duplicateCount > 0 ? ` (${duplicateCount} duplicate(s) skipped)` : "";

        const problems: string[] = [];
        if (failedCount > 0) {
            problems.push(
                `${failedCount} failed` +
                    (invalidEmails.length > 0 ? ` (${invalidEmails.length} invalid address(es))` : ""),
            );
        }
        if (skippedCount > 0) {
            problems.push(`${skippedCount} skipped as possibly already sent`);
        }

        return NextResponse.json({
            success: failedCount === 0 && skippedCount === 0,
            message:
                problems.length === 0
                    ? `Sent to ${requestedCount} recipient(s)${duplicateNote}`
                    : `Sent to ${successCount} of ${requestedCount} recipient(s); ${problems.join(", ")}` +
                      duplicateNote +
                      (stopReason ? `. Stopped early: ${stopReason}` : ""),
            results,
            recipientCount: requestedCount,
            duplicateCount,
            successCount,
            failedCount,
            failedRecipients,
            skippedCount,
            skippedRecipients,
            retryableCount,
            stopReason: stopReason ?? null,
        });
    } catch (error) {
        console.error("Error sending emails:", error);
        return NextResponse.json(
            { error: "Internal server error" },
            { status: 500 },
        );
    }
}
