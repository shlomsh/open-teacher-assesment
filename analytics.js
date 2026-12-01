// Google Analytics 4 — privacy-minimal setup.
//   * No cookies / no local storage (client_storage: 'none'), no ad signals.
//   * No automatic page_view: the URL hash holds the student id, so we never
//     let GA read location. app.src.js calls gaPageView(path) from trackView()
//     with the cosmetic path only (/, /students, /exam).
// Kept as a separate file (not inline) because the CSP has script-src 'self'.
(function () {
  var ID = 'G-J79HMS5ERY';

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;

  gtag('js', new Date());
  gtag('config', ID, {
    send_page_view: false,
    client_storage: 'none',
    allow_google_signals: false,
    allow_ad_personalization_signals: false
  });

  window.gaPageView = function (path) {
    gtag('event', 'page_view', {
      page_location: location.origin + path,
      page_path: path
    });
  };

  // Loaded async; if offline or blocked the queued events are simply dropped.
  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
  document.head.appendChild(s);
})();
