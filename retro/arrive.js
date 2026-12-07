// arrive.js: came to /retro/ through the front page's Konsool icon (fx/transit.js): the page
// switches on, as the other Konsool pages do (konsool/konsool.js, konsool.css).
'use strict';

(function () {
  try {
    if (sessionStorage.getItem('konsool-on')) {
      sessionStorage.removeItem('konsool-on');
      document.body.classList.add('switch-on');
    }
  } catch (e) { /* no storage: no switch-on */ }
})();
