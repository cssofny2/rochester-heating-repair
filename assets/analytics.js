/* Rochester Heating Repair — GA4 + conversion events.
   ================================================================
   TODO (Mike): replace G-XXXXXXX below with the GA4 Measurement ID
   (GA4 Admin > Data streams > your web stream > Measurement ID).
   While the placeholder is in place, Google Analytics is NOT loaded
   and no data is sent anywhere.
   ================================================================ */
(function () {
  var GA_MEASUREMENT_ID = "G-XXXXXXX"; // TODO: fill in the GA4 measurement ID

  var configured = /^G-[A-Z0-9]{6,}$/.test(GA_MEASUREMENT_ID) && GA_MEASUREMENT_ID !== "G-XXXXXXX";
  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;

  if (configured) {
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(GA_MEASUREMENT_ID);
    document.head.appendChild(s);
    gtag("js", new Date());
    gtag("config", GA_MEASUREMENT_ID);
  }

  function track(name, params) {
    params = params || {};
    params.page_path = location.pathname;
    if (configured) {
      gtag("event", name, params);
    } else if (window.RHR_DEBUG_ANALYTICS) {
      console.log("[analytics placeholder]", name, params);
    }
  }
  window.rhrTrack = track;

  // Click-to-call: any tel: link (header, body, sticky call bar).
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
    if (!a) return;
    var where = a.closest(".callbar") ? "callbar" : a.closest("header") ? "header" : a.closest("footer") ? "footer" : a.closest(".sisters") ? "network_strip" : "body";
    track("phone_click", { link_url: a.getAttribute("href"), link_location: where });
  }, true);

  // Lead forms: fired by /assets/lead-form.js after the server confirms the lead was stored.
  document.addEventListener("rhr:lead_submitted", function (e) {
    var d = (e && e.detail) || {};
    track("generate_lead", { form_id: d.form || "lead", service: d.service || "", town: d.town || "" });
    track("form_submit", { form_id: d.form || "lead" });
  });

  // Troubleshooter: "Send summary by email" (opens the visitor's email app).
  var emailBtn = document.getElementById("emailBtn");
  if (emailBtn) {
    emailBtn.addEventListener("click", function () {
      track("troubleshooter_email_send", { form_id: "troubleshooter" });
    });
  }
})();
