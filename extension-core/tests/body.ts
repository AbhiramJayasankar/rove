/** A request body as JSON, whether it was sent as text or as a Blob (model requests are Blobs). */
export async function bodyJson(body: unknown): Promise<any> {
  return JSON.parse(typeof body === "string" ? body : await (body as Blob).text());
}
