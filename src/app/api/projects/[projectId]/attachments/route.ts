import { handleUpload } from "@/http/upload-route";

export const dynamic = "force-dynamic";

/**
 * Uploads one file for an item still being written on the create form (Phase 11 D18): "create
 * items" and "attach files" on the project. Seen only by its uploader until the item is created.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  return handleUpload(request, { projectId: (await params).projectId });
}
