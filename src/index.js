import { handleBookApi } from "./book-api.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // サーバー保存API（復旧コード方式）。記録はD1に預かる。
    if (url.pathname.startsWith("/api/book/")) {
      return handleBookApi(request, env);
    }
    // トップ（/）はグループ選択ページ（public/index.html）。
    // グループ名だけのURLは、そのグループの手帳へ寄せる。
    if (url.pathname === '/comiqon') {
      return Response.redirect(url.origin + '/comiqon/', 302);
    }
    return env.ASSETS.fetch(request);
  }
};
