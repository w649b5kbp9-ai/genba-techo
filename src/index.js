export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // トップ（/）はグループ選択ページ（public/index.html）。
    // グループ名だけのURLは、そのグループの手帳へ寄せる。
    if (url.pathname === '/comiqon') {
      return Response.redirect(url.origin + '/comiqon/', 302);
    }
    return env.ASSETS.fetch(request);
  }
};
