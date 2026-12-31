/* Rochester Heating Repair — lead forms.
   Posts every form.lead[data-lead-form] to /api/lead as JSON, shows a thank-you
   state on success, and offers the phone number if the request fails.
   Captures UTM parameters (kept in sessionStorage so they survive page changes). */
(function () {
  var UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid"];

  function storedUtm() {
    var out = {};
    try {
      var qs = new URLSearchParams(location.search);
      var saved = JSON.parse(sessionStorage.getItem("rhr_utm") || "{}");
      var found = false;
      UTM.forEach(function (k) { if (qs.get(k)) { saved[k] = qs.get(k).slice(0, 150); found = true; } });
      if (found) sessionStorage.setItem("rhr_utm", JSON.stringify(saved));
      out = saved;
    } catch (e) { /* storage blocked: fall back to the current URL */ 
      try { var q2 = new URLSearchParams(location.search); UTM.forEach(function (k) { if (q2.get(k)) out[k] = q2.get(k).slice(0, 150); }); } catch (e2) {}
    }
    return out;
  }

  function field(form, name) {
    var el = form.elements[name];
    return el && typeof el.value === "string" ? el.value.trim() : "";
  }

  var forms = document.querySelectorAll("form[data-lead-form]");
  Array.prototype.forEach.call(forms, function (form) {
    var status = form.querySelector(".form-status");
    var button = form.querySelector('button[type="submit"]');
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!form.checkValidity()) { form.reportValidity(); return; }
      var data = {
        name: field(form, "name"),
        phone: field(form, "phone"),
        town: field(form, "town"),
        service: field(form, "service"),
        message: field(form, "message"),
        company_website: field(form, "company_website"),
        page: location.pathname,
        referrer: document.referrer ? document.referrer.slice(0, 300) : "",
        form: form.getAttribute("data-lead-form") || "lead"
      };
      var utm = storedUtm();
      UTM.forEach(function (k) { if (utm[k]) data[k] = utm[k]; });

      if (button) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
      if (status) { status.textContent = "Sending your request…"; status.className = "form-status"; }

      fetch("/api/lead", {
        method: "POST",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify(data)
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { res: res, body: body }; });
      }).then(function (r) {
        if (r.res.ok && r.body && r.body.ok) {
          var thanks = document.createElement("div");
          thanks.className = "callout form-thanks";
          thanks.setAttribute("role", "status");
          thanks.setAttribute("tabindex", "-1");
          thanks.innerHTML = "<p><strong>Thank you" + (data.name ? ", " + data.name.replace(/[<>&"]/g, "") : "") + ". Your request was received.</strong></p>" +
            "<p>It goes to our referral desk and is passed to our local heating partner, who will call you back. " +
            "If the house has no heat right now, please call <a href=\"tel:+15858880014\">(585) 888-0014</a> instead of waiting.</p>";
          form.parentNode.replaceChild(thanks, form);
          thanks.focus();
          try { document.dispatchEvent(new CustomEvent("rhr:lead_submitted", { detail: { form: data.form, service: data.service, town: data.town } })); } catch (e) {}
          return;
        }
        var msg;
        if (r.res.status === 400 && r.body && r.body.fields) {
          msg = Object.keys(r.body.fields).map(function (k) { return r.body.fields[k]; }).join(" ");
        } else if (r.res.status === 429) {
          msg = "Too many requests from this connection. Please wait a few minutes, or call (585) 888-0014.";
        } else {
          msg = "Sorry, your request could not be sent. Please call (585) 888-0014 or email contact@rochesterheatingrepair.com.";
        }
        if (status) { status.textContent = msg; status.className = "form-status error"; }
      }).catch(function () {
        if (status) { status.textContent = "Sorry, your request could not be sent. Please call (585) 888-0014 or email contact@rochesterheatingrepair.com."; status.className = "form-status error"; }
      }).then(function () {
        if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
      });
    });
  });
})();
