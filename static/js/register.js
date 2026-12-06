/*
 * Essence Learning – event registration form (/register/?e=<event-id>&src=<tag>)
 * Talks to the Apps Script backend in services/scripts/event-registration.
 * Payment gateway: Paytm (JS Checkout). Gateway-specific code here is only loadCheckout() and openCheckout().
 * The browser never decides that a payment succeeded: after checkout it asks the backend ("verify"), which asks Paytm.
 * Endpoint comes from hugo.toml (params.registration_endpoint) via data-api on #elreg.
 * Demo without a backend: hugo server --config hugo.toml,hugo.mock.toml
 *
 * Always asked (fixed in the page): name, date of birth, mobile, email, education, course, consent.
 * Everything else is per event: the backend sends the event's questions and this file draws them in #qFields.
 */
(function () {
  var root = document.getElementById("elreg");
  if (!root) return;
  var API = root.dataset.api || "";
  var MOCK = root.dataset.mock === "true";
  var ORG = root.dataset.org || "Essence Learning";
  var BRAND = "#0f172a";

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var EVENT_ID = (params.get("e") || "").trim().toLowerCase();
  var SOURCE = (params.get("src") || "").trim().slice(0, 40);
  var RESUME = { regId: (params.get("r") || "").trim(), t: (params.get("t") || "").trim() };   // from the reminder email's pay link
  var STORE_KEY = "el_reg_" + EVENT_ID;
  var EV = null, PENDING = null, QUESTIONS = [], HAS_DESC = false;
  var today = new Date();
  var MOB = /^[6-9]\d{9}$/, EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // ---------- backend ----------
  async function call(action, payload) {
    if (MOCK) return mock(action, payload || {});
    if (!API) throw new Error("No registration endpoint configured");
    var res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },   // simple request: no CORS preflight (Apps Script can't answer one)
      body: JSON.stringify(Object.assign({ action: action }, payload || {}))
    });
    if (!res.ok) throw new Error("Server error " + res.status);
    return res.json();
  }
  var mockSeq = 41;
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function mock(action, p) {
    await wait(400);
    if (action === "event") {
      if (p.eventId === "closed-demo") return { ok: true, event: { id: p.eventId, name: "Old Fair", status: "Closed" } };
      if (p.eventId === "upcoming-demo") return { ok: true, event: { id: p.eventId, name: "Career Fair 2027 (Demo)", date: "10 Jan 2027", venue: "Bangalore", status: "Upcoming" } };
      var island = /pb|island|andaman/.test(p.eventId);
      return { ok: true, event: { id: p.eventId, name: island ? "Port Blair Career Day (Demo)" : "Career Fair 2027 (Demo)",
        date: "10 Jan 2027", venue: island ? "Port Blair" : "Bangalore", fee: 99, status: "Open", gateway: "Paytm",
        feePolicy: "Adjustable against course fee",
        description: "**10 am – 4 pm** · Hall B, BizzHub Koramangala\n- Free career counselling for Aviation & Hospitality\n- Spot interviews for airport ground staff roles\n- Bring: 2 photos, 10th/12th marksheet copies\n\n[See all courses](https://essencelearning.in/courses/)",
        feePolicyText: /terms/.test(p.eventId) ? "Refundable until 8 Jan 2027. Fully adjustable against any course fee within 6 months." : "This fee will be adjusted against your course fee when you enrol. It is not refundable if you do not enrol.",
        feePolicyCustom: /terms/.test(p.eventId),
        questions: [
          { id: "father_name", label: "Father's name", type: "text", required: true, hint: "", choices: [] },
          { id: "father_occupation", label: "Father's occupation", type: "text", required: true, hint: "", choices: [] },
          { id: "alt_mobile", label: "Alternate mobile number", type: "phone", required: false, hint: "", choices: [] },
          { id: "address", label: "Address", type: "longtext", required: true, hint: "House, street, town/city, district, state, PIN", choices: [] },
          { id: "height", label: "Height", type: "height", required: true, hint: "", choices: [] },
          { id: "english", label: "Fluency in English", type: "buttons", required: true, hint: "", choices: ["Good", "Average", "Basic"] },
          { id: "languages", label: "Languages known", type: "text", required: true, hint: "e.g. English, Hindi, Kannada", choices: [] },
          island ? { id: "relocate_mainland", label: "Ready to relocate to the mainland for training and placement?", type: "yesno", required: true, hint: "", choices: [] }
                 : { id: "relocate_blr", label: "Ready to relocate to Bangalore for training and placement?", type: "yesno", required: true, hint: "", choices: [] }
        ] } };
    }
    if (action === "register") {
      if (p.data && p.data.mobile === "9999999999") return { ok: false, code: "DUPLICATE", regId: "DEMO-0007", error: "This mobile number is already registered for this event." };
      mockSeq++; return { ok: true, regId: "DEMO-00" + mockSeq, orderId: "DEMO-00" + mockSeq + "-1", token: "demo", amount: "99.00", fee: 99, t: "demo", gateway: { name: "Paytm" } };
    }
    if (action === "verify") return p.orderId === "fail" ? { ok: false, code: "FAILED", error: "Your payment has been declined by your bank." }
                                                        : { ok: true, regId: p.regId, paymentId: "T2026120600123", fee: 99 };
    if (action === "resume") {
      if (p.t === "paid") return { ok: false, code: "PAID", regId: p.regId };
      if (p.t !== "demo") return { ok: false, code: "BAD_LINK", error: "This payment link is not valid." };
      return { ok: true, regId: p.regId, orderId: p.regId + "-2", token: "demo", amount: "99.00", fee: 99, t: "demo", name: "Asha Rao", gateway: { name: "Paytm" } };
    }
    return { ok: false, error: "Unknown action" };
  }

  // ---------- helpers ----------
  var VIEWS = ["vLoading", "vClosed", "vForm", "vPending", "vWorking", "vDone"];
  function show(view) {
    VIEWS.forEach(function (v) { $(v).hidden = (v !== view); });
    $("evDesc").hidden = !(view === "vForm" && HAS_DESC);   // description only alongside the form
    if (root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: "start" });   // only when scrolled past the form's top
  }
  function working(msg) { $("workingMsg").textContent = msg || "Please wait…"; show("vWorking"); }
  function store(obj) { try { obj ? localStorage.setItem(STORE_KEY, JSON.stringify(obj)) : localStorage.removeItem(STORE_KEY); } catch (e) {} }
  function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { return null; } }
  function rupees(n) { return "₹" + Number(n).toLocaleString("en-IN"); }
  function closed(title, msg) { $("closedTitle").textContent = title; $("closedMsg").textContent = msg; show("vClosed"); }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (attrs[k] != null) e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }
  function digitsOnly(input) {
    input.addEventListener("input", function () {
      var d = this.value.replace(/\D/g, "");
      if (d.length > 10 && /^(91|0)/.test(d)) d = d.slice(-10);   // pasted +91 / 0 prefix
      this.value = d.slice(0, 10);
    });
  }

  $("dob").max = today.toISOString().slice(0, 10);
  $("dob").min = (today.getFullYear() - 60) + "-01-01";
  digitsOnly($("mobile"));

  // ---------- event description: light Markdown, rendered safely ----------
  // Everything is HTML-escaped first, so any HTML in the sheet shows as plain text and can't run.
  // Then only these are turned into formatting: **bold**, *italic* / _italic_, "- " or "* " bullet lines,
  // [text](https://link), blank line = new paragraph, single line break = line break.
  function escapeHtml(t) { return String(t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function inlineMd(t) {
    return t
      .replace(/\[([^\]\n]{1,200})\]\((https:\/\/[^\s()<>]{1,500})\)/g, function (m, text, url) {
        return /&quot;|&#39;/.test(url) ? m : '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + "</a>";
      })
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
      .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  }
  function renderMarkdown(src) {
    var lines = escapeHtml(String(src || "").slice(0, 1000)).replace(/\r\n?/g, "\n").split("\n");
    var html = "", para = [], list = [];
    function flushPara() { if (para.length) { html += "<p>" + para.map(inlineMd).join("<br>") + "</p>"; para = []; } }
    function flushList() { if (list.length) { html += "<ul>" + list.map(function (li) { return "<li>" + inlineMd(li) + "</li>"; }).join("") + "</ul>"; list = []; } }
    lines.forEach(function (line) {
      var m = /^\s*[-*•]\s+(.*)$/.exec(line);
      if (m) { flushPara(); list.push(m[1]); }
      else if (!line.trim()) { flushPara(); flushList(); }
      else { flushList(); para.push(line.trim()); }
    });
    flushPara(); flushList();
    return html;
  }
  window.ELRegister = { renderMarkdown: renderMarkdown };   // exposed for testing
  function showDescription(text) {
    var box = $("evDesc"), body = $("evDescBody"), more = $("evDescMore");
    HAS_DESC = !!(text && String(text).trim());
    if (!HAS_DESC) { box.hidden = true; return; }
    body.innerHTML = renderMarkdown(text);
    box.hidden = false;   // must be visible to measure; show() keeps it in sync afterwards
    body.classList.add("clamped"); more.hidden = true;
    if (body.scrollHeight > body.clientHeight + 4) {
      more.hidden = false;
      more.onclick = function () {
        var open = body.classList.toggle("clamped");
        more.textContent = open ? "Read more" : "Show less";
      };
    } else body.classList.remove("clamped");
  }

  // ---------- this event's questions ----------
  var ERR = {
    phone: "Enter a valid 10-digit number, different from your main mobile number.",
    email: "Please enter a valid email address.", number: "Please enter a number.",
    height: "Please select your height.", date: "Please enter a date."
  };
  function renderQuestions(questions) {
    QUESTIONS = questions || [];
    var box = $("qFields"); box.innerHTML = "";
    $("qCard").hidden = !QUESTIONS.length;
    QUESTIONS.forEach(function (q) {
      var fid = "q_" + q.id;
      var field = el("div", { "class": "field", "data-f": fid });
      var lbl = el("label", { "class": "lbl", "for": (q.type === "height" ? fid + "_ft" : fid) }, q.label + " ");
      if (q.required) lbl.appendChild(el("span", { "class": "req" }, "*"));
      if (q.type === "buttons" || q.type === "yesno") lbl.removeAttribute("for");
      field.appendChild(lbl);
      var input;
      switch (q.type) {
        case "longtext":
          input = el("textarea", { id: fid, maxlength: "400", placeholder: q.hint || null }); field.appendChild(input); break;
        case "phone":
          var wrap = el("div", { "class": "prefix" }); wrap.appendChild(el("span", null, "+91"));
          input = el("input", { type: "tel", id: fid, inputmode: "numeric" }); digitsOnly(input);
          wrap.appendChild(input); field.appendChild(wrap); break;
        case "email": input = el("input", { type: "email", id: fid, maxlength: "100", placeholder: q.hint || null }); field.appendChild(input); break;
        case "number": input = el("input", { type: "text", id: fid, inputmode: "decimal", maxlength: "15", placeholder: q.hint || null }); field.appendChild(input); break;
        case "date": input = el("input", { type: "date", id: fid }); field.appendChild(input); break;
        case "dropdown":
          input = el("select", { id: fid }); input.appendChild(el("option", { value: "" }, "Select"));
          q.choices.forEach(function (c) { input.appendChild(el("option", null, c)); });
          field.appendChild(input); break;
        case "buttons": case "yesno":
          var chips = el("div", { "class": "chips" });
          (q.type === "yesno" ? ["Yes", "No"] : q.choices).forEach(function (c) {
            var l = el("label"); l.appendChild(el("input", { type: "radio", name: fid, value: c })); l.appendChild(el("span", null, c));
            chips.appendChild(l);
          });
          field.appendChild(chips); break;
        case "height":
          var row = el("div", { "class": "row" });
          var ft = el("select", { id: fid + "_ft", "aria-label": "Feet" }); ft.appendChild(el("option", { value: "" }, "Feet"));
          ["4 ft", "5 ft", "6 ft"].forEach(function (x) { ft.appendChild(el("option", null, x)); });
          var inch = el("select", { id: fid + "_in", "aria-label": "Inches" }); inch.appendChild(el("option", { value: "" }, "Inches"));
          for (var i = 0; i <= 11; i++) inch.appendChild(el("option", null, i + " in"));
          row.appendChild(ft); row.appendChild(inch); field.appendChild(row); break;
        default:   // short text
          input = el("input", { type: "text", id: fid, maxlength: "120", placeholder: q.hint || null }); field.appendChild(input);
      }
      if (q.hint && (q.type === "buttons" || q.type === "yesno" || q.type === "dropdown" || q.type === "date" || q.type === "phone")) field.appendChild(el("div", { "class": "hint" }, q.hint));
      field.appendChild(el("div", { "class": "err" }, ERR[q.type] || (q.type === "text" || q.type === "longtext" ? "Please fill this in." : "Please choose one.")));
      box.appendChild(field);
    });
  }
  function answerOf(q) {
    var fid = "q_" + q.id;
    if (q.type === "buttons" || q.type === "yesno") { var r = form.querySelector('input[name="' + fid + '"]:checked'); return r ? r.value : ""; }
    if (q.type === "height") { var f = $(fid + "_ft").value, i = $(fid + "_in").value; return f && i ? f + " " + i : (f || i ? "partial" : ""); }
    return $(fid).value.trim();
  }
  function setAnswer(q, v) {
    if (v == null || v === "") return;
    var fid = "q_" + q.id;
    if (q.type === "buttons" || q.type === "yesno") { var r = form.querySelector('input[name="' + fid + '"][value="' + String(v).replace(/"/g, "") + '"]'); if (r) r.checked = true; return; }
    if (q.type === "height") { var m = /^(\d ft) (\d+ in)$/.exec(v); if (m) { $(fid + "_ft").value = m[1]; $(fid + "_in").value = m[2]; } return; }
    $(fid).value = v;
  }
  function answerOk(q, v, mobile) {
    if (!v) return !q.required;
    switch (q.type) {
      case "text": return v.length >= 2 && v.length <= 120;
      case "longtext": return v.length >= 2 && v.length <= 400;
      case "phone": return MOB.test(v) && v !== mobile;
      case "email": return EMAIL.test(v);
      case "number": return /^-?\d+(\.\d+)?$/.test(v);
      case "date": return /^\d{4}-\d{2}-\d{2}$/.test(v);
      case "dropdown": case "buttons": return q.choices.indexOf(v) >= 0;
      case "yesno": return v === "Yes" || v === "No";
      case "height": return /^[4-6] ft (\d|1[01]) in$/.test(v);
    }
    return true;
  }

  // ---------- values & validation ----------
  var form = $("vForm");
  function age(dob) {
    var d = new Date(dob + "T00:00:00"); if (isNaN(d)) return NaN;
    var a = today.getFullYear() - d.getFullYear(), m = today.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < d.getDate())) a--; return a;
  }
  function values() {
    var answers = {};
    QUESTIONS.forEach(function (q) { answers[q.id] = answerOf(q); });
    return {
      name: $("name").value.trim().replace(/\s+/g, " "),
      mobile: $("mobile").value.trim(),
      email: $("email").value.trim().toLowerCase(),
      dob: $("dob").value,
      education: $("education").value, course: $("course").value,
      answers: answers,
      consent: $("consent").checked, guardian: $("guardian").checked,
      website: $("website").value   // spam trap, always empty for real visitors
    };
  }
  function check(v) {
    var bad = {}, a = age(v.dob);
    if (v.name.length < 2) bad.name = 1;
    if (!MOB.test(v.mobile)) bad.mobile = 1;
    if (!EMAIL.test(v.email)) bad.email = 1;
    if (!v.dob || isNaN(a) || a < 13 || a > 60) bad.dob = 1;
    if (!v.education) bad.education = 1;
    if (!v.course) bad.course = 1;
    QUESTIONS.forEach(function (q) { if (!answerOk(q, v.answers[q.id], v.mobile)) bad["q_" + q.id] = 1; });
    if (!v.consent) bad.consent = 1;
    if (!isNaN(a) && a < 18 && !v.guardian) bad.guardian = 1;
    return bad;
  }
  function paint(bad) { form.querySelectorAll(".field").forEach(function (f) { f.classList.toggle("invalid", !!bad[f.dataset.f]); }); }
  function guardianToggle(v) { var a = age(v.dob); $("guardianWrap").hidden = !(v.dob && !isNaN(a) && a < 18); }
  var touched = false;
  function draftOf(v) { var c = Object.assign({}, v); delete c.website; return c; }
  form.addEventListener("input", function () {
    var v = values(); guardianToggle(v);
    if (touched) paint(check(v));
    store({ draft: draftOf(v), pending: PENDING });
  });
  form.addEventListener("change", function () { form.dispatchEvent(new Event("input")); });
  function fillForm(v) {
    if (!v) return;
    ["name", "mobile", "email", "dob", "education", "course"].forEach(function (k) { if (v[k] != null && $(k)) $(k).value = v[k]; });
    QUESTIONS.forEach(function (q) { setAnswer(q, (v.answers || {})[q.id]); });
    $("consent").checked = !!v.consent; $("guardian").checked = !!v.guardian; guardianToggle(v);
  }
  function formError(msg) {
    show("vForm"); $("submitBtn").disabled = false;
    $("formError").textContent = msg; $("formError").classList.add("show");
  }

  // ---------- submit ----------
  form.addEventListener("submit", async function (ev) {
    ev.preventDefault(); touched = true;
    var v = values(); paint(check(v));
    var first = form.querySelector(".field.invalid");
    if (first) { first.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    $("formError").classList.remove("show");
    $("submitBtn").disabled = true;
    working("Saving your details…");
    try {
      var r = await call("register", { eventId: EVENT_ID, source: SOURCE, data: v });
      if (!r.ok) {
        var msg = r.error || "Something went wrong. Please try again.";
        if (r.code === "DUPLICATE" && r.regId) msg += " Your registration ID is " + r.regId + ".";
        return formError(msg);
      }
      if (!r.orderId && !r.payLater) { store(null); return done({ regId: r.regId, free: true, name: v.name }); }   // free event
      PENDING = { regId: r.regId, t: r.t, fee: r.fee, name: v.name };
      if (r.payLater) { store({ draft: draftOf(v), pending: PENDING }); return pending(r.error || ""); }
      store({ draft: draftOf(v), pending: PENDING });
      openCheckout(r);
    } catch (e) {
      formError("Couldn't reach the server. Check your internet connection and try again.");
    }
  });

  // ---------- payment ----------
  function pending(msg) {
    $("pendingId").textContent = PENDING.regId;
    $("retryBtn").textContent = "Pay " + rupees(PENDING.fee) + " now";
    $("payError").textContent = msg || ""; $("payError").classList.toggle("show", !!msg);
    show("vPending");
  }
  // "Pay now": every tap starts a fresh attempt on the backend (Paytm's checkout token lasts 15 minutes).
  async function pay() {
    var ready = PENDING.ready; PENDING.ready = null;
    if (ready && Date.now() - ready.at < 10 * 60 * 1000) return openCheckout(ready);   // attempt already prepared (pay link)
    working("Opening the payment page…");
    try {
      var r = await call("resume", { eventId: EVENT_ID, regId: PENDING.regId, t: PENDING.t });
      if (r.ok) return openCheckout(r);
      if (r.code === "PAID") { store(null); done({ regId: r.regId || PENDING.regId, name: PENDING.name, fee: PENDING.fee }); return; }
      pending(r.error || "Couldn't open the payment page. Please try again.");
    } catch (e) {
      pending("Couldn't reach the server. Check your internet connection and tap Pay now.");
    }
  }

  // Loads Paytm's checkout script for this merchant once.
  var checkoutReady = null;
  function loadCheckout(gw) {
    if (checkoutReady) return checkoutReady;
    checkoutReady = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = gw.host + "/merchantpgpui/checkoutjs/merchants/" + encodeURIComponent(gw.mid) + ".js";
      s.crossOrigin = "anonymous";
      s.onload = function () {
        if (window.Paytm && window.Paytm.CheckoutJS) window.Paytm.CheckoutJS.onLoad(function () { resolve(window.Paytm.CheckoutJS); });
        else reject(new Error("checkout missing"));
      };
      s.onerror = function () { checkoutReady = null; reject(new Error("checkout failed to load")); };
      document.head.appendChild(s);
    });
    return checkoutReady;
  }

  // Opens the payment page for one attempt (r = backend reply with orderId, token, amount, gateway).
  async function openCheckout(r) {
    PENDING.orderId = r.orderId; PENDING.fee = r.fee || PENDING.fee;
    if (MOCK) return mockCheckout();
    working("Opening the payment page…");
    var finished = false;
    try {
      var CheckoutJS = await loadCheckout(r.gateway);
      await CheckoutJS.init({
        root: "", flow: "DEFAULT",
        data: { orderId: r.orderId, token: r.token, tokenType: "TXN_TOKEN", amount: r.amount },
        merchant: { name: ORG, redirect: false },
        handler: {
          notifyMerchant: function (eventName) {
            // The student closed the payment page (or it expired) without finishing.
            if (!finished && /CLOSE|EXPIRE|INVALID/i.test(String(eventName))) { finished = true; pending(""); }
          },
          transactionStatus: function (res) {
            finished = true;
            try { CheckoutJS.close(); } catch (e) { /* already closed */ }
            verify(r.orderId, res || {});
          }
        }
      });
      CheckoutJS.invoke();
    } catch (e) {
      pending("The payment page didn't load. Check your internet connection and tap Pay now.");
    }
  }

  // Ask the backend whether this attempt really succeeded (it checks with Paytm).
  async function verify(orderId, res) {
    working("Confirming your payment…");
    var said = String(res.STATUS || res.status || "");
    try {
      var r = await call("verify", { eventId: EVENT_ID, regId: PENDING.regId, orderId: orderId });
      if (r.ok) { store(null); return done({ regId: r.regId, paymentId: r.paymentId, fee: r.fee, name: PENDING.name }); }
      if (r.code === "FAILED") return pending("Payment failed: " + (r.error || "it did not go through") + " If any money was deducted, your bank will return it. Tap Pay now to try again.");
      if (r.code === "PENDING" || said === "TXN_SUCCESS") {   // the bank hasn't finished: the backend's 10-minute check will confirm it
        store(null); return done({ regId: PENDING.regId, paymentId: res.TXNID || "", unverified: true, name: PENDING.name, fee: PENDING.fee });
      }
      pending(r.error || "");
    } catch (e) {
      if (said === "TXN_SUCCESS") { store(null); return done({ regId: PENDING.regId, paymentId: res.TXNID || "", unverified: true, name: PENDING.name, fee: PENDING.fee }); }
      pending("Couldn't confirm the payment. If money was taken, it will show as confirmed within a few minutes. Otherwise tap Pay now.");
    }
  }
  function done(d) {
    $("doneId").textContent = d.regId;
    $("doneTitle").textContent = d.unverified ? "Payment received" : "You're registered!";
    $("doneMsg").textContent = d.unverified
      ? "We're confirming your payment. It will reflect within a few minutes. Please keep this screenshot."
      : "Please take a screenshot of this screen. Our team will contact you shortly.";
    var kv = [["Name", d.name], ["Event", EV ? EV.name : ""]];
    if (!d.free) { kv.push(["Amount", rupees(d.fee || (EV && EV.fee) || 0)], ["Payment ID", d.paymentId || ""], ["Fee policy", EV && EV.feePolicy]);
      if (EV && EV.feePolicyCustom) kv.push(["Fee terms", EV.feePolicyText]); }
    $("doneKv").innerHTML = "";
    kv.forEach(function (p) {
      if (!p[1]) return;
      $("doneKv").append(el("dt", null, p[0]), el("dd", null, p[1]));
    });
    PENDING = null; show("vDone");
  }
  $("retryBtn").addEventListener("click", pay);
  $("editLink").addEventListener("click", function (e) { e.preventDefault(); PENDING = null; store({ draft: draftOf(values()) }); $("submitBtn").disabled = false; show("vForm"); });
  $("newBtn").addEventListener("click", function () { form.reset(); touched = false; paint({}); $("guardianWrap").hidden = true; $("submitBtn").disabled = false; store(null); show("vForm"); });

  function mockCheckout() {
    var bg = el("div", { "class": "elreg-sheet-bg" });
    bg.innerHTML = '<div class="elreg-sheet"><h2 style="margin:0 0 6px;font-size:17px;font-weight:700">Demo payment (no real money)</h2>' +
      '<p style="margin:0 0 16px;color:#6b7280;font-size:14px">In live use this is the Paytm payment page with UPI, cards and netbanking.</p>' +
      '<button class="btn" id="mPay" style="display:block;width:100%;border:0;border-radius:12px;padding:15px;font-weight:600;background:#f59e0b;color:#fff">Pay ' + rupees(PENDING.fee) + ' (simulate success)</button>' +
      '<button id="mFail" style="display:block;width:100%;margin-top:10px;border:1px solid #d1d5db;border-radius:12px;padding:15px;font-weight:600;background:#fff">Close without paying</button></div>';
    document.body.appendChild(bg);
    bg.querySelector("#mPay").onclick = function () { bg.remove(); verify(PENDING.orderId, { STATUS: "TXN_SUCCESS" }); };
    bg.querySelector("#mFail").onclick = function () { bg.remove(); pending(""); };
  }

  // ---------- reopen payment from the reminder email ----------
  async function resume() {
    working("Opening your registration…");
    var r = await call("resume", { eventId: EVENT_ID, regId: RESUME.regId, t: RESUME.t });
    if (r.ok) {
      PENDING = { regId: r.regId, t: r.t, fee: r.fee, name: r.name };
      store({ pending: PENDING });
      PENDING.ready = Object.assign({ at: Date.now() }, r);   // first "Pay now" uses this attempt
      return pending("");
    }
    if (r.code === "PENDING") { PENDING = { regId: RESUME.regId, t: RESUME.t, fee: (EV && EV.fee) || 0 }; return pending(r.error); }
    if (r.code === "PAID") { done({ regId: r.regId || RESUME.regId, free: true }); $("doneTitle").textContent = "Already confirmed"; $("doneMsg").textContent = "You're already registered for this event (the ID is shown below). There's nothing more to pay. Our team will contact you soon."; return; }
    return closed("Link not valid", (r.error || "This payment link is not valid.") + " Please contact us, or register again by scanning the event QR code.");
  }

  // ---------- boot ----------
  async function boot() {
    if (!EVENT_ID) return closed("Scan the event QR code", "This form opens from the QR code at an Essence Learning event. Please scan it again, or contact us.");
    try {
      var r = await call("event", { eventId: EVENT_ID });
      if (!r.ok || !r.event) return closed("Event not found", "Please scan the QR code at the event again, or contact us.");
      EV = r.event;
      $("evName").textContent = EV.name;
      $("evMeta").textContent = [EV.date, EV.venue].filter(Boolean).join(" · ");
      document.title = EV.name + " | Register | " + ORG;
      if (RESUME.regId && RESUME.t) return resume();
      if (EV.status === "Upcoming") return closed("Registrations open soon", "Registrations for this event haven't opened yet. Please scan the QR code again when they open" +
        (EV.date ? " (the event is on " + EV.date + ")." : "."));
      if (EV.status !== "Open") { return closed("Registrations are closed", "Registrations for this event are closed. Please contact us for upcoming events."); }
      showDescription(EV.description);
      renderQuestions(EV.questions);
      if (EV.fee > 0) {
        $("submitBtn").textContent = "Pay " + rupees(EV.fee) + " & Submit";
        $("feeNote").textContent = "Secure payment via UPI, card or netbanking" + (EV.gateway ? " (" + EV.gateway + ")." : ".");
        $("policyTitle").textContent = rupees(EV.fee) + " registration fee" + (EV.feePolicy ? " · " + EV.feePolicy : "");
        $("policyText").textContent = (EV.feePolicyCustom ? "Terms for this event: " : "") + (EV.feePolicyText || "");
        $("policyBox").hidden = false; $("feeAccept").hidden = false;
      }
      var saved = load();
      if (saved && saved.draft) fillForm(saved.draft);
      if (saved && saved.pending && saved.pending.t) { PENDING = saved.pending; return pending(""); }   // (older saved attempts without t: start again)
      show("vForm");
    } catch (e) {
      closed("Can't connect", "Please check your internet connection and reload this page.");
    }
  }
  boot();
})();
