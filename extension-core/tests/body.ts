/** A request body as JSON, whether it was sent as text or as bytes (model requests are bytes). */
export async function bodyJson(body: unknown): Promise<any> {
  return JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array));
}

/** Whether a request asks for the summary of a chat: at the end of the chat, or from its text. */
export const isSummaryRequest = (body: any) =>
  String(body.messages[0].content).startsWith("You compact the history") ||
  body.messages.slice(-2).some((message: any) => String(message.content).startsWith("[Rove note] Stop here and write a summary"));
