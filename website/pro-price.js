// Prices on the public pages. Pages carry one amount per plan, marked
// data-pro-price or data-max-price; without this script that is all there is.
//
// Pro: what it cost before, struck through beside the price until FORMER_UNTIL is
// over (UTC). $29.99 was the public price from 14 October 2026 on.
// Max: sold at its launch price, with the regular price struck through beside it, until
// LAUNCH_ENDS. From then on the page shows what the price in the settings charges
// (GET /api/prices), and without an answer the regular one, never less than is
// charged. REGULAR was not charged before that day: no word calls it a former or a
// regular price; a screen reader hears it as shown, then "Launch discount".
//
// The values are the app's (packages/web/src/lib/pricing.ts);
// .github/scripts/check-price-consistency.mjs compares them.
(function () {
  var FORMER = "$29.99";
  var FORMER_UNTIL = "2027-03-31";
  var REGULAR = "$59.99";
  var LAUNCH_ENDS = "2027-04-01T07:00:00Z";
  var PRICES = "https://api.klorn.ai/api/prices";
  var all = {
    en: { was: "Was " + FORMER + ", now ", launch: "Launch discount" },
    ko: { was: "이전 가격 " + FORMER + ", 지금 가격 ", launch: "출시 할인" },
    zh: { was: "原价 " + FORMER + "，现价 ", launch: "上线优惠" },
  };
  var words = all[document.documentElement.lang.slice(0, 2)] || all.en;

  // `hidden`: `said` names the struck amount already, so the figure itself is not read.
  function strike(price, amount, said, hidden) {
    var seen = document.createElement("s");
    seen.className = "was";
    if (hidden) seen.setAttribute("aria-hidden", "true");
    seen.textContent = amount;
    var heard = document.createElement("span");
    heard.textContent = said;
    heard.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
    // Keeps the hidden words inside a table that scrolls sideways.
    price.style.position = "relative";
    if (hidden) price.prepend(heard, seen, " ");
    else price.prepend(seen, " ", heard);
  }

  if (Date.now() <= Date.parse(FORMER_UNTIL + "T23:59:59.999Z")) {
    document.querySelectorAll("[data-pro-price]").forEach(function (price) {
      strike(price, FORMER, words.was, true);
    });
  }

  var max = document.querySelectorAll("[data-max-price]");
  if (Date.now() < Date.parse(LAUNCH_ENDS)) {
    max.forEach(function (price) {
      strike(price, REGULAR, words.launch + ", ", false);
      var launch = document.createElement("span");
      launch.className = "launch";
      launch.setAttribute("aria-hidden", "true");
      launch.textContent = words.launch;
      // In the table the unit follows the amount, and the words follow both.
      (price.tagName === "STRONG" ? price.parentNode : price).append(" ", launch);
    });
  } else if (max.length > 0) {
    var show = function (amount) {
      max.forEach(function (price) {
        // The amount is the first text in it; a unit may follow.
        price.firstChild.textContent = amount;
      });
    };
    fetch(PRICES)
      .then(function (answer) { return answer.json(); })
      .then(function (prices) {
        var cents = prices.maxMonthlyCents;
        show(cents > 0 ? "$" + (cents / 100).toFixed(2) : REGULAR);
      })
      .catch(function () { show(REGULAR); });
  }
})();
