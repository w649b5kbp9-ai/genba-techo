# 現場手帳

アイドルグループ別の現場記録手帳。`genba.dol-navi.com/<グループ名>/` で公開する。

- トップ（グループ選択）: `public/index.html`（https://genba.dol-navi.com/）。グループ追加時はこのファイルの `GROUPS` に1件足す
- こみっきゅおん！: `public/comiqon/`（https://genba.dol-navi.com/comiqon/）
- 他のグループは `public/<グループ名>/` を増やす
- push すると Cloudflare Workers Builds で自動デプロイされる
- セトリは `public/comiqon/setlists.json`（毎晩自動反映）
- 記録のサーバー保存は復旧コード方式（`src/book-api.js`、D1 `genba-techo`）。
  アカウント登録なしで、サーバーにはコードのハッシュだけを保存する。
  テスト環境は別Worker＋別D1（`genba-techo-test`）で、同じAPIコードを使う
