import { handleUpload } from "@/http/upload-route";

export const dynamic = "force-dynamic";

/** Adds one file to an item (Phase 11 D6, D12): "attach files" on the item. */
export async function POST(request: Request, { params }: { params: Promise<{ itemId: string }> }) {
  return handleUpload(request, { itemId: (await params).itemId });
}
