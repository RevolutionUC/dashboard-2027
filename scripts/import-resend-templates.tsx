import * as React from "react";
import { render } from "@react-email/render";
import { Resend } from "resend";
import { emailTemplates, type EmailTemplateMeta } from "../lib/templates";

const DROPPED_ALIASES = new Set(["verify-email", "lattice-reset-password"]);

// Matches BATCH_DELAY_MS in app/api/emails/send/route.ts.
const DELAY_MS = 600;

// Props that render each variable as a Resend marker in the HTML.
const MARKER_PROPS = {
    firstName: "{{{RECIPIENT_NAME}}}",
    yesConfirmationUrl: "{{{YES_URL}}}",
    noConfirmationUrl: "{{{NO_URL}}}",
    portalUrl: "{{{PORTAL_URL}}}",
};

// Every variable a template may use, with its fallback (null = none).
const VARIABLE_FALLBACKS: Record<string, string | null> = {
    RECIPIENT_NAME: "Hacker",
    YES_URL: null,
    NO_URL: null,
    PORTAL_URL: null,
};

const VARIABLE_PATTERN = /\{\{\{([A-Z_]+)\}\}\}/g;

interface ImportItem {
    alias: string;
    name: string;
    subject: string;
    component: React.ComponentType<any>;
    extraProps: Record<string, unknown>;
}

interface PreparedTemplate {
    alias: string;
    name: string;
    subject: string;
    html: string;
    variables: { key: string; type: "string"; fallbackValue: string | null }[];
}

function buildImportList(templates: EmailTemplateMeta[]): ImportItem[] {
    const items: ImportItem[] = [];

    for (const t of templates) {
        if (DROPPED_ALIASES.has(t.id)) continue;

        items.push({
            alias: t.id,
            name: t.name,
            subject: t.subject,
            component: t.component,
            extraProps: t.id === "general" ? { body: "" } : {},
        });

        if (t.id === "confirm-attendance") {
            items.push({
                alias: "confirm-attendance-waitlist",
                name: "Confirm Attendance (Waitlist)",
                subject: t.subject,
                component: t.component,
                extraProps: { offWaitlist: true },
            });
        }
    }

    return items;
}

function extractVariables(alias: string, html: string): PreparedTemplate["variables"] {
    const keys: string[] = [];
    for (const match of html.matchAll(VARIABLE_PATTERN)) {
        if (!keys.includes(match[1])) keys.push(match[1]);
    }

    const unknown = keys.filter((key) => !(key in VARIABLE_FALLBACKS));
    if (unknown.length > 0) {
        throw new Error(`${alias}: unknown variable(s) ${unknown.join(", ")}`);
    }

    return keys.map((key) => ({
        key,
        type: "string" as const,
        fallbackValue: VARIABLE_FALLBACKS[key],
    }));
}

async function prepare(item: ImportItem): Promise<PreparedTemplate> {
    const element = React.createElement(item.component, {
        ...MARKER_PROPS,
        ...item.extraProps,
    });
    const html = await render(element);

    return {
        alias: item.alias,
        name: item.name,
        subject: item.subject,
        html,
        variables: extractVariables(item.alias, html),
    };
}

async function listExistingTemplates(
    resend: Resend,
): Promise<Map<string, { status: string }>> {
    const existing = new Map<string, { status: string }>();
    let after: string | undefined;

    while (true) {
        const { data, error } = await resend.templates.list(
            after ? { limit: 100, after } : { limit: 100 },
        );
        if (error) {
            throw new Error(`Couldn't list templates: ${error.name}: ${error.message}`);
        }

        for (const t of data.data) {
            if (t.alias) existing.set(t.alias, { status: t.status });
        }

        if (!data.has_more || data.data.length === 0) break;
        after = data.data[data.data.length - 1].id;
    }

    return existing;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describeVariables(variables: PreparedTemplate["variables"]): string {
    return variables.length > 0 ? variables.map((v) => v.key).join(", ") : "(none)";
}

async function main() {
    const dryRun = process.argv.slice(2).includes("--dry-run");

    const apiKey = process.env.RESEND_API_KEY;
    if (!dryRun && !apiKey) {
        console.error(
            "RESEND_API_KEY is not set. Run with a full-access key for this command only:\n" +
                "  RESEND_API_KEY=re_xxx npm run email:import\n" +
                "or preview without a key:\n" +
                "  npm run email:import -- --dry-run",
        );
        process.exit(1);
    }

    const prepared: PreparedTemplate[] = [];
    for (const item of buildImportList(emailTemplates)) {
        prepared.push(await prepare(item));
    }

    if (dryRun) {
        console.log(`Dry run: ${prepared.length} templates would be imported.\n`);
        for (const t of prepared) {
            console.log(`${t.alias}`);
            console.log(`  name:      ${t.name}`);
            console.log(`  subject:   ${t.subject}`);
            console.log(`  variables: ${describeVariables(t.variables)}`);
            console.log(`  html:      ${t.html.length} chars`);
        }
        return;
    }

    const resend = new Resend(apiKey);
    const existing = await listExistingTemplates(resend);

    const created: string[] = [];
    const skipped: string[] = [];
    const failed: { alias: string; message: string }[] = [];

    for (const [index, t] of prepared.entries()) {
        const found = existing.get(t.alias);
        if (found) {
            const note = found.status === "published" ? "" : ` (${found.status}: publish it in Resend)`;
            console.log(`skip    ${t.alias}: alias already exists${note}`);
            skipped.push(t.alias);
            continue;
        }

        if (index > 0) await sleep(DELAY_MS);

        // Create and publish as separate calls so a publish failure is
        // reported as such: the draft then exists and a re-run skips it.
        const { data, error } = await resend.templates.create({
            name: t.name,
            alias: t.alias,
            subject: t.subject,
            html: t.html,
            variables: t.variables,
        });
        if (error) {
            console.error(`FAILED  ${t.alias}: ${error.name}: ${error.message}`);
            failed.push({ alias: t.alias, message: `${error.name}: ${error.message}` });
            continue;
        }

        await sleep(DELAY_MS);
        const published = await resend.templates.publish(data.id);
        if (published.error) {
            const message = `created as draft ${data.id} but publish failed: ${published.error.name}: ${published.error.message}`;
            console.error(`FAILED  ${t.alias}: ${message}`);
            failed.push({ alias: t.alias, message });
            continue;
        }

        console.log(`create  ${t.alias} [${describeVariables(t.variables)}]`);
        created.push(t.alias);
    }

    console.log(
        `\nSummary: ${created.length} created, ${skipped.length} skipped, ${failed.length} failed.`,
    );
    for (const f of failed) console.log(`  ${f.alias}: ${f.message}`);

    if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
