/** A request body as JSON, whether it was sent as text or as bytes (model requests are bytes). */
export async function bodyJson(body: unknown): Promise<any> {
  return JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array));
}
