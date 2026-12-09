import { NextRequest, NextResponse } from "next/server";
import { getAccessInfo } from "@/lib/auth";
import { getTemplateHtml, listPublishedTemplates } from "@/lib/resend";

/**
 * GET              → the published Resend templates, with their variables.
 * GET ?alias=<x>   → the published HTML of one template.
 *
 * Open to the same people as the Emails page: approved users who aren't organizers.
 */
export async function GET(request: NextRequest) {
    const sessionInfo = await getAccessInfo();
    if (!sessionInfo) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!sessionInfo.isApproved) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (sessionInfo.dashboardRole === "organizer") {
        return NextResponse.json(
            { error: "Forbidden - insufficient permissions" },
            { status: 403 },
        );
    }

    const alias = request.nextUrl.searchParams.get("alias");

    if (alias !== null) {
        if (!alias.trim()) {
            return NextResponse.json({ error: "alias is empty" }, { status: 400 });
        }
        const result = await getTemplateHtml(alias);
        if (!result.ok) {
            return NextResponse.json(
                { error: result.error },
                { status: result.notFound ? 404 : 502 },
            );
        }
        return NextResponse.json({ html: result.html });
    }

    const result = await listPublishedTemplates();
    if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: 502 });
    }
    return NextResponse.json({ templates: result.templates });
}
