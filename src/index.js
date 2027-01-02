import { handleBookApi } from "./book-api.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // サーバー保存API（復旧コード方式）。記録はD1に預かる。
    if (url.pathname.startsWith("/api/book/") || url.pathname === "/api/visit") {
      return handleBookApi(request, env);
    }
    // 公演予定データのプロキシ。配信元にCORSが無いため同一オリジンで中継し、
    // クライアントはテキストとして受け取ってJSON部分だけを解析する
    // （外部スクリプトを同一オリジンで実行しない）。
    if (url.pathname === "/api/events" || url.pathname === "/api/songs") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(JSON.stringify({ error: "method_not_allowed" }), {
          status: 405,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      }
      try {
        const upstream = await fetch("https://dol-navi.com/" + (url.pathname === "/api/songs" ? "songs-data.js" : "events-data.js"), {
          cf: { cacheTtl: 300, cacheEverything: true },
        });
        if (!upstream.ok) throw new Error("upstream " + upstream.status);
        const text = await upstream.text();
        return new Response(text, {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=300",
            "x-content-type-options": "nosniff",
          },
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: "events_unavailable" }), {
          status: 502,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      }
    }
    if (url.pathname.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    // トップ（/）はグループ選択ページ（public/index.html）。
    // グループ名だけのURLは、そのグループの手帳へ寄せる。
    if (url.pathname === '/comiqon') {
      return Response.redirect(url.origin + '/comiqon/', 302);
    }
    return env.ASSETS.fetch(request);
  }
};
