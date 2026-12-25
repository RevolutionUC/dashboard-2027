import { NextResponse } from "next/server";
import { db, must, now } from "@/lib/db";
import { ACCESS_REQUEST_COLUMNS } from "@/lib/db/columns";
import { APP_ROLES, type AppRole } from "@/lib/auth";
import { sendApprovalEmail, sendDenialEmail } from "@/lib/email";
import { logAction } from "@/lib/audit";
import { withAdminSession } from "@/lib/api/admin-auth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/admin/approvals - List access requests
export async function GET(request: Request) {
  return withAdminSession(async () => {
    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get("status");

    let query = db.from("access_requests").select(ACCESS_REQUEST_COLUMNS);

    if (
      statusFilter &&
      ["pending", "approved", "denied"].includes(statusFilter)
    ) {
      query = query.eq("status", statusFilter as "pending" | "approved" | "denied");
    }

    const requests = must(await query.order("requested_at", { ascending: true }));
    return NextResponse.json(requests);
  });
}

// PATCH /api/admin/approvals - Approve or deny a request
export async function PATCH(request: Request) {
  return withAdminSession(async (session) => {
    const body = await request.json();
    const { requestId, action, role } = body as {
      requestId: string;
      action: "approve" | "deny" | "revoke" | "change_role";
      role?: string;
    };

    if (!requestId || !["approve", "deny", "revoke", "change_role"].includes(action)) {
      return NextResponse.json(
        {
          error:
            "Invalid request. Provide requestId and action (approve/deny/revoke/change_role).",
        },
        { status: 400 },
      );
    }

    const isRoleAction = action === "approve" || action === "change_role";

    // Validate role if approving
    if (isRoleAction && role && !(APP_ROLES as readonly string[]).includes(role)) {
      return NextResponse.json(
        { error: "Invalid role. Must be lead, organizer, or admin." },
        { status: 400 },
      );
    }

    if (action === "change_role" && !role) {
      return NextResponse.json({ error: "Role is required." }, { status: 400 });
    }

    const assignedRole: AppRole | undefined = isRoleAction ? ((role as AppRole) || "lead") : undefined;

    // Get the access request
    const existingRequest = must(
      await db.from("access_requests").select(ACCESS_REQUEST_COLUMNS).eq("id", requestId).maybeSingle(),
    );

    if (!existingRequest) {
      return NextResponse.json({ error: "Request not found" }, { status: 404 });
    }

    if (action !== "approve" && existingRequest.userId === session.user.id) {
      return NextResponse.json(
        { error: "You can't deny, revoke or change the role of your own access." },
        { status: 400 },
      );
    }

    // Roles live in Supabase RBAC (public.user_roles), keyed by the Supabase auth user id.
    if (!UUID_RE.test(existingRequest.userId)) {
      return NextResponse.json(
        { error: "This account predates Supabase Auth. Ask the user to sign up again." },
        { status: 400 },
      );
    }

    if (action === "change_role") {
      if (existingRequest.status !== "approved") {
        return NextResponse.json(
          { error: "Only approved users can have their role changed." },
          { status: 400 },
        );
      }

      const currentRole = must(
        await db.from("user_roles").select("role").eq("user_id", existingRequest.userId).maybeSingle(),
      );

      // Never leave the dashboard without an admin
      if (currentRole?.role === "admin" && assignedRole !== "admin") {
        const admins = must(await db.from("user_roles").select("user_id").eq("role", "admin"));
        if (admins.length <= 1) {
          return NextResponse.json({ error: "You can't remove the last admin." }, { status: 400 });
        }
      }
    }

    if (assignedRole) {
      must(
        await db
          .from("user_roles")
          .upsert(
            { user_id: existingRequest.userId, role: assignedRole, updated_at: now() },
            { onConflict: "user_id" },
          ),
      );
    } else {
      // Deny and revoke both remove the role.
      must(await db.from("user_roles").delete().eq("user_id", existingRequest.userId));
    }

    const newStatus = isRoleAction ? "approved" : "denied";
    // Update the access request
    must(
      await db
        .from("access_requests")
        .update({
          status: newStatus,
          ...(assignedRole && { role: assignedRole }),
          ...(action !== "change_role" && { reviewed_at: now(), reviewed_by: session.user.id }),
        })
        .eq("id", requestId),
    );

    // Force a sign-out so the new role (or revoked access) applies right away
    if (action === "change_role" || action === "revoke") {
      const { error: signOutError } = await db.rpc("revoke_user_sessions", {
        target_user_id: existingRequest.userId,
      });
      if (signOutError) {
        console.error("Failed to sign the user out:", signOutError);
      }
    }

    if (action === "approve") {
      await logAction({
        userId: session.user.id,
        name: session.user.name,
        email: session.user.email,
        action: "APPROVE_USER",
        details: {
          targetName: existingRequest.name,
          targetEmail: existingRequest.email,
          assignedRole: assignedRole,
        },
      });
    } else if (action === "revoke") {
      await logAction({
        userId: session.user.id,
        name: session.user.name,
        email: session.user.email,
        action: "REVOKE_USER",
        details: {
          targetName: existingRequest.name,
          targetEmail: existingRequest.email,
        },
      });
    } else if (action === "change_role") {
      // TODO: log this once the database has a CHANGE_ROLE value in the `actions` enum
    } else {
      // Deny
      await logAction({
        userId: session.user.id,
        name: session.user.name,
        email: session.user.email,
        action: "DENY_USER",
        details: {
          targetName: existingRequest.name,
          targetEmail: existingRequest.email,
        },
      });
    }

    // Send notification email (fire-and-forget) - only for approve/deny, not revoke
    if (action === "approve") {
      sendApprovalEmail(existingRequest.email, existingRequest.name).catch(
        (err: unknown) => console.error("Failed to send approval email:", err),
      );
    } else if (action === "deny") {
      sendDenialEmail(existingRequest.email, existingRequest.name).catch(
        (err: unknown) => console.error("Failed to send denial email:", err),
      );
    }

    return NextResponse.json({
      success: true,
      status: newStatus,
    });
  });
}