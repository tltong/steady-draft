import overview from "../site/index.html?raw";

export function GET() {
  return new Response(overview, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
