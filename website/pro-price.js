// The price of Pro on the public pages. A page carries the price alone, marked
// data-pro-price; without this script that is all there is. Until FORMER_UNTIL is
// over (UTC), what Pro cost before stands struck through beside it: $29.99 was the
// public price from 14 October 2026 on.
//
// The values are the app's (packages/web/src/lib/pricing.ts);
// .github/scripts/check-price-consistency.mjs compares them.
(function () {
  var FORMER = "$29.99";
  var FORMER_UNTIL = "2027-03-31";
  var all = {
    en: "Was " + FORMER + ", now ",
    ko: "이전 가격 " + FORMER + ", 지금 가격 ",
    zh: "原价 " + FORMER + "，现价 ",
  };
  if (Date.now() > Date.parse(FORMER_UNTIL + "T23:59:59.999Z")) return;
  document.querySelectorAll("[data-pro-price]").forEach(function (price) {
    var seen = document.createElement("s");
    seen.className = "was";
    seen.setAttribute("aria-hidden", "true");
    seen.textContent = FORMER;
    var heard = document.createElement("span");
    heard.textContent = all[document.documentElement.lang.slice(0, 2)] || all.en;
    heard.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
    // Keeps the hidden words inside a table that scrolls sideways.
    price.style.position = "relative";
    price.prepend(heard, seen, " ");
  });
})();
