import { createServer } from "node:http";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary request JSON
export type FakeRequest = { headers: Headers; body: any };
type Handler = (request: FakeRequest, index: number) => Response | Promise<Response>;

/** A real HTTP boundary, bound exclusively to loopback. */
export async function startFakeOpenAI(handler: Handler): Promise<{
  url: string;
  requests: FakeRequest[];
  close(): Promise<void>;
}> {
  const requests: FakeRequest[] = [];
  const server = createServer(async (incoming, outgoing) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const request = { headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
      requests.push(request);
      const response = await handler(request, requests.length - 1);
      if (outgoing.destroyed) return;
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!outgoing.destroyed) {
        outgoing.writeHead(500);
        outgoing.end();
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Không mở được server giả.");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
