// Amelie's one rule on top of marked, shared by the main and the detached window.
//
// Anything with an `@` and a dot is an e-mail address to GFM, so a password like
// `P@ss1.x2` came up as a blue mailto: link (serekkr, 16/12/2026). A BARE one is now plain
// text; a link written on purpose — `<a@b.c>` or `[text](mailto:…)` — is still a link.
function amelieMarkedRules() {
  if (typeof marked === 'undefined' || marked._amelieRules) return;
  marked._amelieRules = true;
  marked.use({
    walkTokens(t) {
      if (t.type === 'link' && /^mailto:/i.test(t.href || '') && !/^[<[]/.test(t.raw || '')) {
        t.type = 'text'; delete t.tokens;
      }
    },
  });
}
