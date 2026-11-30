export function GET(request: Request) {
  const { search } = new URL(request.url);
  return new Response(null, { status: 302, headers: { "Cache-Control": "no-store", Location: "/coach" + search } });
}
