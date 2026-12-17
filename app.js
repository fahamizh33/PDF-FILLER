if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

// Keadaan aplikasi dalam RAM sahaja (Zero Persistence)
let uploadedPdfBytes = null;
let appMode = "idle"; // 'idle' | 'kkm' | 'acroform' | 'generic'
let scannedFields = [];
let currentStepIndex = 0;
let toastTimer = null;

const SERVICES = [
  "X-Ray Am",
  "CT",
  "MRI",
  "US",
  "Fluoro",
  "Angio",
  "IR",
  "MMG",
  "BMD",
  "Media Imej",
  "Digitize Image",
  "Pelaporan",
];

const form = document.getElementById("radiologyForm");
const pdfInput = document.getElementById("pdfInput");
const scanLoader = document.getElementById("scanLoader");
const analysisResult = document.getElementById("analysisResult");
const scanSummaryCard = document.getElementById("scanSummaryCard");
const alertContainer = document.getElementById("alertContainer");
const kkmStepsContainer = document.getElementById("kkmStepsContainer");
const dynamicStepsContainer = document.getElementById("dynamicStepsContainer");
const reviewSummary = document.getElementById("reviewSummary");
const toastEl = document.getElementById("toast");

const btnPrev = document.getElementById("btnPrev");
const btnNext = document.getElementById("btnNext");
const btnReset = document.getElementById("btnReset");
const btnPrint = document.getElementById("btnPrint");
const btnExportPdf = document.getElementById("btnExportPdf");

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 4500);
}

// Tukar input huruf besar secara automatik
["namaPenuh", "hospitalKlinik"].forEach((id) => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener("input", (e) => {
      e.target.value = e.target.value.toUpperCase();
    });
  }
});

// Auto-isi Tarikh Lahir, Umur & Jantina daripada No. KP 12-digit (MyKad)
function parseMyKad(rawValue) {
  const digits = rawValue.replace(/\D/g, "");
  if (digits.length !== 12) return null;

  const yy = parseInt(digits.slice(0, 2), 10);
  const mm = parseInt(digits.slice(2, 4), 10);
  const dd = parseInt(digits.slice(4, 6), 10);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;

  const now = new Date();
  const currentYY = now.getFullYear() % 100;
  const fullYear = yy <= currentYY ? 2000 + yy : 1900 + yy;

  const dob = new Date(fullYear, mm - 1, dd);
  if (
    dob.getFullYear() !== fullYear ||
    dob.getMonth() !== mm - 1 ||
    dob.getDate() !== dd
  ) {
    return null;
  }

  let age = now.getFullYear() - fullYear;
  const monthDiff = now.getMonth() - (mm - 1);
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dd)) {
    age -= 1;
  }

  const lastDigit = parseInt(digits.slice(11, 12), 10);
  const jantina = lastDigit % 2 === 1 ? "L" : "P";
  const isoDate = `${fullYear}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  return { isoDate, age: Math.max(0, age), jantina };
}

document.getElementById("noKp").addEventListener("input", (e) => {
  const parsed = parseMyKad(e.target.value);
  if (!parsed) return;
  document.getElementById("tarikhLahir").value = parsed.isoDate;
  document.getElementById("umur").value = String(parsed.age);
  const radio = form.querySelector(`input[name="jantina"][value="${parsed.jantina}"]`);
  if (radio) radio.checked = true;
});

// Dapatkan senarai langkah aktif mengikut mod semasa
function getActiveSteps() {
  const steps = [document.querySelector('section.wizard-step[data-step-title="Imbasan PDF"]')];
  if (appMode === "kkm") {
    steps.push(...kkmStepsContainer.querySelectorAll(".wizard-step"));
  } else if (appMode === "acroform" || appMode === "generic") {
    steps.push(...dynamicStepsContainer.querySelectorAll(".wizard-step"));
  }
  if (appMode !== "idle") {
    steps.push(document.getElementById("finalReviewStep"));
  }
  return steps;
}

function updateStepperUI() {
  const allSteps = document.querySelectorAll(".wizard-step");
  allSteps.forEach((s) => s.classList.remove("active"));

  const activeSteps = getActiveSteps();
  if (currentStepIndex >= activeSteps.length) currentStepIndex = activeSteps.length - 1;
  if (currentStepIndex < 0) currentStepIndex = 0;

  const activeStep = activeSteps[currentStepIndex];
  if (activeStep) activeStep.classList.add("active");

  const total = activeSteps.length;
  const pct = total > 1 ? Math.round((currentStepIndex / (total - 1)) * 100) : 0;
  const title = activeStep?.dataset.stepTitle || "Imbasan PDF";

  document.getElementById("stepCounterText").textContent = `Langkah ${currentStepIndex + 1} / ${total}: ${title}`;
  document.getElementById("stepProgressPct").textContent = `${pct}%`;
  document.getElementById("progressFill").style.width = `${pct}%`;

  btnPrev.disabled = currentStepIndex === 0;
  btnNext.disabled = appMode === "idle" || currentStepIndex === total - 1;

  if (activeStep?.id === "finalReviewStep") {
    renderReviewSummary();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ENJIN PENGIMBAS PDF UNIVERSAL (Imbas mana-mana PDF yang dimuat naik terlebih dahulu)
pdfInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  scanLoader.classList.remove("hidden");
  scanSummaryCard.classList.add("hidden");
  analysisResult.textContent = "Memulakan imbasan enjin PDF...";

  try {
    const buffer = await file.arrayBuffer();
    uploadedPdfBytes = new Uint8Array(buffer);

    const libDoc = await PDFLib.PDFDocument.load(uploadedPdfBytes.slice());
    const pdfForm = libDoc.getForm();
    const acroFields = pdfForm.getFields();

    const jsDoc = await pdfjsLib.getDocument({ data: uploadedPdfBytes.slice() }).promise;
    let fullText = "";
    const detectedLabels = [];

    for (let p = 1; p <= jsDoc.numPages; p++) {
      const page = await jsDoc.getPage(p);
      const textContent = await page.getTextContent();
      const pageStrings = [];

      for (const item of textContent.items) {
        const str = item.str.trim();
        if (!str) continue;
        pageStrings.push(str);

        if (/^(\d+[\.\)]\s*)?[A-Za-z\s\/\(\)-]{3,40}:?$/.test(str) && (str.endsWith(":") || /^\d+[\.\)]/.test(str))) {
          const cleanLabel = str.replace(/:$/, "").trim();
          if (!detectedLabels.some((f) => f.label === cleanLabel)) {
            detectedLabels.push({
              name: `field_p${p}_${detectedLabels.length}`,
              label: cleanLabel,
              type: "text",
              pageIndex: p - 1,
              x: Math.round(item.transform[4]),
              y: Math.round(item.transform[5]),
              labelWidth: Math.round(item.width || 80),
            });
          }
        }
      }
      fullText += pageStrings.join(" ") + "\n";
    }

    const isKKM = /PER\.SS-RA301|PERMOHONAN PEMERIKSAAN RADIOLOGI/i.test(fullText);

    if (isKKM) {
      activateKKMMode(file.name, jsDoc.numPages, fullText, true);
    } else if (acroFields.length > 0) {
      activateAcroFormMode(file.name, jsDoc.numPages, acroFields);
    } else {
      activateGenericPdfMode(file.name, jsDoc.numPages, detectedLabels);
    }
  } catch (err) {
    uploadedPdfBytes = null;
    appMode = "idle";
    analysisResult.textContent = "Ralat mengimbas fail PDF. Pastikan fail PDF sah dan tidak disulitkan kata laluan.";
  } finally {
    scanLoader.classList.add("hidden");
  }
});

function activateKKMMode(fileName, numPages, extractedText, hasUploadedPdf) {
  appMode = "kkm";
  kkmStepsContainer.classList.remove("hidden");
  dynamicStepsContainer.innerHTML = "";

  const hospMatch = extractedText.match(/HOSPITAL\s+[A-Z\s]{3,35}/i);
  const hospInput = document.getElementById("hospitalKlinik");
  if (hospMatch && !hospInput.value.trim()) {
    hospInput.value = hospMatch[0].replace(/\s+/g, " ").trim().toUpperCase();
  }

  const exportNote = hasUploadedPdf
    ? "Tindihan tepat di atas PDF asal (100% format & jadual asal dikekalkan)"
    : "Templat terbina dalam PER.SS-RA301 (2 muka surat A4)";

  analysisResult.textContent = `Imbasan selesai: Templat Rasmi PER.SS-RA301 (KKM) dikesan daripada "${fileName}".`;
  scanSummaryCard.innerHTML = `<strong>Hasil Imbasan Enjin:</strong><br>• Mod: Templat PER.SS-RA301 (Pind1/2018)<br>• Jumlah Halaman: ${numPages}<br>• Output Export: ${exportNote}<br>• Langkah: 4 Langkah Klinikal + 1 Semakan`;
  scanSummaryCard.classList.remove("hidden");
  document.getElementById("headerModeLabel").textContent = "Templat PER.SS-RA301 (KKM) • Mod RAM Sahaja";
  updateStepperUI();
}

function activateAcroFormMode(fileName, numPages, acroFields) {
  appMode = "acroform";
  kkmStepsContainer.classList.add("hidden");

  scannedFields = acroFields.map((f, idx) => {
    const ctor = f.constructor.name;
    let type = "text";
    if (ctor.includes("CheckBox")) type = "checkbox";
    else if (ctor.includes("Dropdown")) type = "select";
    return {
      name: f.getName(),
      label: f.getName().replace(/[_-]+/g, " "),
      type,
      options: type === "select" && f.getOptions ? f.getOptions() : [],
      id: `acro_${idx}`,
    };
  });

  renderDynamicSteps(scannedFields, "Medan Interaktif PDF");
  analysisResult.textContent = `Imbasan selesai: ${scannedFields.length} medan interaktif (AcroForm) dikesan dalam "${fileName}".`;
  scanSummaryCard.innerHTML = `<strong>Hasil Imbasan Enjin:</strong><br>• Mod: Pengisian Terus AcroForm (100% PDF asal)<br>• Jumlah Halaman: ${numPages}<br>• Medan Dikesan: ${scannedFields.length} medan`;
  scanSummaryCard.classList.remove("hidden");
  document.getElementById("headerModeLabel").textContent = `PDF Dinamik (${scannedFields.length} Medan) • RAM Sahaja`;
  updateStepperUI();
}

function activateGenericPdfMode(fileName, numPages, detectedLabels) {
  appMode = "generic";
  kkmStepsContainer.classList.add("hidden");

  scannedFields = detectedLabels.length > 0
    ? detectedLabels
    : [
        { name: "tajukDokumen", label: "Tajuk / Rujukan Dokumen", type: "text", pageIndex: 0, x: 50, y: 760, labelWidth: 90 },
        { name: "namaPemohon", label: "Nama Penuh", type: "text", pageIndex: 0, x: 50, y: 730, labelWidth: 90 },
        { name: "noPengenalan", label: "No. KP / Rujukan", type: "text", pageIndex: 0, x: 50, y: 700, labelWidth: 90 },
        { name: "catatanTambahan", label: "Butiran / Catatan Tambahan", type: "textarea", pageIndex: 0, x: 50, y: 650, labelWidth: 90 },
      ];

  renderDynamicSteps(scannedFields, "Medan Teks Dikesan");
  analysisResult.textContent = `Imbasan selesai: ${scannedFields.length} medan diekstrak daripada "${fileName}".`;
  scanSummaryCard.innerHTML = `<strong>Hasil Imbasan Enjin:</strong><br>• Mod: PDF Rata (Tindihan Teks di Atas PDF Asal)<br>• Jumlah Halaman: ${numPages}<br>• Medan Dijana: ${scannedFields.length} medan`;
  scanSummaryCard.classList.remove("hidden");
  document.getElementById("headerModeLabel").textContent = `PDF Umum (${scannedFields.length} Medan) • RAM Sahaja`;
  updateStepperUI();
}

// Jana langkah Multi-Step secara automatik (maksimum 6 medan per langkah)
function renderDynamicSteps(fields, stepPrefix) {
  dynamicStepsContainer.innerHTML = "";
  const chunkSize = 6;

  for (let i = 0; i < fields.length; i += chunkSize) {
    const chunk = fields.slice(i, i + chunkSize);
    const stepNum = Math.floor(i / chunkSize) + 1;
    const section = document.createElement("section");
    section.className = "card wizard-step print-section";
    section.dataset.stepTitle = `${stepPrefix} (${stepNum})`;

    let html = `<h2>${stepPrefix} — Bahagian ${stepNum}</h2>`;
    chunk.forEach((f) => {
      if (f.type === "checkbox") {
        html += `<div class="form-group"><label><input type="checkbox" name="${f.name}" /> ${f.label}</label></div>`;
      } else if (f.type === "select") {
        const opts = f.options.map((o) => `<option value="${o}">${o}</option>`).join("");
        html += `<div class="form-group"><label>${f.label}</label><select name="${f.name}"><option value="">-- Pilih --</option>${opts}</select></div>`;
      } else if (f.type === "textarea") {
        html += `<div class="form-group"><label>${f.label}</label><textarea name="${f.name}" rows="3"></textarea></div>`;
      } else {
        html += `<div class="form-group"><label>${f.label}</label><input type="text" name="${f.name}" placeholder="Isi ${f.label}" /></div>`;
      }
    });

    section.innerHTML = html;
    dynamicStepsContainer.appendChild(section);
  }
}

// Pilihan terus guna templat KKM tanpa muat naik PDF
document.getElementById("btnUseKKMTemplate").addEventListener("click", () => {
  uploadedPdfBytes = null;
  activateKKMMode("Templat Terbina Dalam", 2, "", false);
  currentStepIndex = 1;
  updateStepperUI();
});

// Semakan dinamik Lampiran 1, 2, 3 untuk mod KKM
function updateDynamicAlerts() {
  if (appMode !== "kkm") {
    alertContainer.innerHTML = "";
    return;
  }
  const alerts = [];
  const mengandung = form.querySelector('input[name="mengandung"]:checked')?.value;
  const layanan = Array.from(form.querySelectorAll('input[name="perkhidmatan"]:checked')).map((el) => el.value);

  if (mengandung === "Ya") {
    alerts.push("Lampiran 1 Diperlukan: Lengkapkan Borang Keizinan Prosedur Bagi Wanita Mengandung Atau Kemungkinan Hamil.");
  }
  if (layanan.includes("MMG")) {
    alerts.push("Lampiran 2 Diperlukan: Lengkapkan Borang Soal Selidik MMG.");
  }
  if (layanan.some((v) => ["Media Imej", "Digitize Image", "Pelaporan"].includes(v))) {
    alerts.push("Peringatan: Nyatakan sebab permohonan Media Imej / Digitize Image / Pelaporan di ruang Ringkasan Klinikal.");
  }
  if (
    document.getElementById("jenamaKontras").value.trim() !== "" ||
    document.getElementById("isipaduKontras").value.trim() !== ""
  ) {
    alerts.push("Lampiran 3 Diperlukan: Pastikan Borang Keizinan Suntikan Media Kontras dilengkapkan.");
  }

  alertContainer.innerHTML = alerts.map((msg) => `<div class="alert-box">${msg}</div>`).join("");
}

form.addEventListener("change", updateDynamicAlerts);
form.addEventListener("input", updateDynamicAlerts);

function renderReviewSummary() {
  const data = new FormData(form);
  const rows = [];
  for (const [key, val] of data.entries()) {
    if (val && val.toString().trim() !== "") {
      rows.push(`<div class="review-row"><strong>${key}</strong><span>${val}</span></div>`);
    }
  }
  reviewSummary.innerHTML = rows.length
    ? rows.join("")
    : "<p class='hint'>Tiada medan diisi lagi. Anda boleh kembali ke langkah sebelumnya untuk mengisi butiran.</p>";
}

// Navigasi Multi-Step
btnPrev.addEventListener("click", () => {
  if (currentStepIndex > 0) {
    currentStepIndex--;
    updateStepperUI();
  }
});

btnNext.addEventListener("click", () => {
  const total = getActiveSteps().length;
  if (currentStepIndex < total - 1) {
    currentStepIndex++;
    updateStepperUI();
  }
});

// Fungsi Reset Penuh (Kosongkan semua data RAM & kembali ke Langkah 0)
function resetAllData() {
  form.reset();
  uploadedPdfBytes = null;
  pdfInput.value = "";
  appMode = "idle";
  scannedFields = [];
  currentStepIndex = 0;
  kkmStepsContainer.classList.add("hidden");
  dynamicStepsContainer.innerHTML = "";
  scanSummaryCard.classList.add("hidden");
  alertContainer.innerHTML = "";
  reviewSummary.innerHTML = "";
  analysisResult.textContent = "Semua data sementara telah dikosongkan. Sedia untuk imbasan PDF baharu.";
  document.getElementById("headerModeLabel").textContent = "Enjin Pengimbas PDF Universal • Mod RAM Sahaja";
  updateStepperUI();
}

btnReset.addEventListener("click", () => {
  if (confirm("Kosongkan semua data dan kembali ke imbasan awal?")) {
    resetAllData();
    showToast("Borang telah direset dan tiada data disimpan.");
  }
});

btnPrint.addEventListener("click", () => {
  window.print();
});

// Pembantu format tarikh/teks untuk PDF
function formatDateMY(isoDate) {
  if (!isoDate) return "";
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatDateTimeMY(dtLocal) {
  if (!dtLocal) return "";
  const [d, t] = dtLocal.split("T");
  return `${formatDateMY(d)} ${t || ""}`.trim();
}

function wrapLines(text, font, size, maxWidth) {
  if (!text) return [];
  const words = String(text).replace(/\r/g, "").split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(test, size) <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawCell(page, x, topY, w, h, rgb, opts = {}) {
  const { fill = null, borderWidth = 0.6 } = opts;
  page.drawRectangle({
    x,
    y: topY - h,
    width: w,
    height: h,
    borderColor: rgb(0.15, 0.15, 0.15),
    borderWidth,
    color: fill || undefined,
  });
}

function drawTextTop(page, text, x, topY, font, size, rgb, color = rgb(0.08, 0.08, 0.08)) {
  if (!text) return;
  page.drawText(String(text), { x, y: topY - size, size, font, color });
}

function drawWrappedTop(page, text, x, topY, maxWidth, font, size, lineHeight, maxLines, rgb) {
  const lines = wrapLines(text, font, size, maxWidth).slice(0, maxLines);
  lines.forEach((line, idx) => {
    drawTextTop(page, line, x, topY - idx * lineHeight, font, size, rgb);
  });
}

function drawChoiceCircle(page, cx, cy, rx, ry, rgb) {
  page.drawEllipse({
    x: cx,
    y: cy,
    xScale: rx,
    yScale: ry,
    borderColor: rgb(0.05, 0.25, 0.55),
    borderWidth: 1.2,
  });
}

// Templat terbina dalam PER.SS-RA301 (apabila tiada PDF dimuat naik)
function buildBuiltInPERSSRA301(pdfDoc, font, fontBold, rgb, values) {
  const A4_W = 595.28;
  const A4_H = 841.89;
  const M = 28;
  const W = A4_W - M * 2;
  const LEFT_W = 356;
  const RIGHT_W = W - LEFT_W;
  const RX = M + LEFT_W;

  const p1 = pdfDoc.addPage([A4_W, A4_H]);
  let y = A4_H - 26;

  p1.drawText("KEMENTERIAN KESIHATAN MALAYSIA", { x: 190, y, size: 10.5, font: fontBold, color: rgb(0, 0, 0) });
  p1.drawText("PER.SS-RA301", { x: A4_W - M - 72, y, size: 8.5, font: fontBold });
  y -= 13;
  p1.drawText("BORANG PERMOHONAN PEMERIKSAAN RADIOLOGI", { x: 165, y, size: 9.5, font: fontBold });
  p1.drawText("(Pind1/2018)", { x: A4_W - M - 64, y, size: 8.5, font: fontBold });
  y -= 16;

  p1.drawText("HOSPITAL / KLINIK :", { x: 185, y, size: 8.5, font: fontBold });
  p1.drawText(values.hospitalKlinik || "", { x: 280, y, size: 8.5, font: fontBold, color: rgb(0.05, 0.2, 0.45) });
  p1.drawLine({ start: { x: 278, y: y - 2 }, end: { x: 470, y: y - 2 }, thickness: 0.6 });
  y -= 14;
  p1.drawText("Bulatkan pada pilihan yang berkenaan.", { x: M, y, size: 7.5, font });
  y -= 6;

  drawCell(p1, M, y, LEFT_W, 16, rgb, { fill: rgb(0.93, 0.94, 0.96) });
  drawCell(p1, RX, y, RIGHT_W, 16, rgb, { fill: rgb(0.93, 0.94, 0.96) });
  drawTextTop(p1, "MAKLUMAT PESAKIT", M + 125, y - 3, fontBold, 8.5, rgb);
  drawTextTop(p1, "KEGUNAAN PEJABAT", RX + 44, y - 3, fontBold, 8.5, rgb);
  y -= 16;

  const r1H = 42;
  drawCell(p1, M, y, 214, r1H, rgb);
  drawTextTop(p1, "1. Nama Penuh (Huruf Besar)", M + 4, y - 3, fontBold, 7.5, rgb);
  drawWrappedTop(p1, values.namaPenuh, M + 6, y - 15, 202, fontBold, 8.5, 10, 2, rgb);

  drawCell(p1, M + 214, y, 142, r1H, rgb);
  drawTextTop(p1, "2. No. Kad Pengenalan / Pasport", M + 218, y - 3, fontBold, 7.5, rgb);
  drawTextTop(p1, values.noKp, M + 220, y - 18, fontBold, 9, rgb);

  const w3 = RIGHT_W / 3;
  drawCell(p1, RX, y, w3, r1H, rgb);
  drawTextTop(p1, "Waktu Terima", RX + 3, y - 3, fontBold, 7, rgb);
  drawTextTop(p1, values.waktuTerima, RX + 6, y - 20, font, 8.5, rgb);

  drawCell(p1, RX + w3, y, w3, r1H, rgb);
  drawTextTop(p1, "Waktu Selesai", RX + w3 + 3, y - 3, fontBold, 7, rgb);
  drawTextTop(p1, values.waktuSelesai, RX + w3 + 6, y - 20, font, 8.5, rgb);

  drawCell(p1, RX + w3 * 2, y, w3, r1H, rgb);
  drawTextTop(p1, "Juru X-Ray", RX + w3 * 2 + 6, y - 3, fontBold, 7, rgb);
  drawWrappedTop(p1, values.juruXray, RX + w3 * 2 + 4, y - 16, w3 - 8, font, 7.5, 9, 2, rgb);
  y -= r1H;

  const r2H = 54;
  drawCell(p1, M, y, 214, r2H, rgb);
  drawTextTop(p1, "3. Alamat Kediaman", M + 4, y - 3, fontBold, 7.5, rgb);
  drawWrappedTop(p1, values.alamat, M + 6, y - 15, 202, font, 8, 10, 3, rgb);

  drawCell(p1, M + 214, y, 142, 34, rgb);
  drawTextTop(p1, "4. Tarikh Lahir", M + 218, y - 3, fontBold, 7.5, rgb);
  drawTextTop(p1, formatDateMY(values.tarikhLahir), M + 224, y - 17, font, 8.5, rgb);

  drawCell(p1, M + 214, y - 34, 142, 20, rgb);
  drawTextTop(p1, "5. Jantina", M + 218, y - 37, fontBold, 7.5, rgb);
  drawTextTop(p1, "L   /   P", M + 286, y - 37, fontBold, 8, rgb);
  if (values.jantina === "L") drawChoiceCircle(p1, M + 289, y - 41, 8, 6.5, rgb);
  if (values.jantina === "P") drawChoiceCircle(p1, M + 312, y - 41, 8, 6.5, rgb);

  drawCell(p1, RX, y, RIGHT_W, 27, rgb);
  drawTextTop(p1, "Tarikh Pemeriksaan:", RX + 4, y - 3, fontBold, 7, rgb);
  drawTextTop(p1, formatDateMY(values.tarikhPeriksa), RX + 78, y - 13, font, 8, rgb);

  drawCell(p1, RX, y - 27, RIGHT_W, 27, rgb);
  drawTextTop(p1, "No. Pemeriksaan:", RX + 4, y - 30, fontBold, 7, rgb);
  drawTextTop(p1, values.noPemeriksaan, RX + 72, y - 40, font, 8, rgb);
  y -= r2H;

  const r3H = 44;
  drawCell(p1, M, y, 120, 22, rgb);
  drawTextTop(p1, "6. No. Telefon", M + 4, y - 2, fontBold, 7, rgb);
  drawTextTop(p1, values.noTel, M + 6, y - 11, font, 8, rgb);

  drawCell(p1, M + 120, y, 94, 22, rgb);
  drawTextTop(p1, "7. Etnik", M + 124, y - 2, fontBold, 7, rgb);
  drawTextTop(p1, values.etnik, M + 126, y - 11, font, 8, rgb);

  drawCell(p1, M + 214, y, 142, 22, rgb);
  drawTextTop(p1, "8. Umur", M + 218, y - 2, fontBold, 7, rgb);
  drawTextTop(p1, values.umur ? `${values.umur} tahun` : "", M + 222, y - 11, font, 8, rgb);

  drawCell(p1, M, y - 22, 120, 22, rgb);
  drawTextTop(p1, "9. No. Daftar Pesakit", M + 4, y - 24, fontBold, 7, rgb);
  drawTextTop(p1, values.noDaftar, M + 6, y - 33, font, 8, rgb);

  drawCell(p1, M + 120, y - 22, 94, 22, rgb);
  drawTextTop(p1, "10. Wad / Klinik / A&E / RH", M + 123, y - 24, fontBold, 6.5, rgb);
  drawTextTop(p1, values.lokasi, M + 125, y - 33, font, 7.5, rgb);

  drawCell(p1, M + 214, y - 22, 142, 22, rgb);
  drawTextTop(p1, "11. Disiplin", M + 218, y - 24, fontBold, 7, rgb);
  drawTextTop(p1, values.disiplin, M + 222, y - 33, font, 8, rgb);

  drawCell(p1, RX, y, RIGHT_W, 14, rgb, { fill: rgb(0.95, 0.96, 0.98) });
  drawTextTop(p1, "19. PAPARAN IMEJ", RX + 52, y - 3, fontBold, 7.5, rgb);
  drawCell(p1, RX, y - 14, RIGHT_W, 15, rgb);
  drawTextTop(p1, `Bilangan Filem : ${values.bilFilem || ""}`, RX + 4, y - 17, font, 7.5, rgb);
  drawCell(p1, RX, y - 29, RIGHT_W, 15, rgb);
  drawTextTop(p1, `Bilangan CD / DVD : ${values.bilCd || ""}`, RX + 4, y - 32, font, 7.5, rgb);
  y -= r3H;

  const r4H = 44;
  drawCell(p1, M, y, 214, 18, rgb);
  drawTextTop(p1, "12. LMP:", M + 4, y - 4, fontBold, 7.5, rgb);
  drawTextTop(p1, formatDateMY(values.lmp), M + 48, y - 4, font, 8, rgb);

  drawCell(p1, M + 214, y, 142, 18, rgb);
  drawTextTop(p1, "*13. Mengandung   Ya  /  Tidak", M + 218, y - 4, fontBold, 7.5, rgb);
  if (values.mengandung === "Ya") drawChoiceCircle(p1, M + 298, y - 8, 9, 6, rgb);
  if (values.mengandung === "Tidak") drawChoiceCircle(p1, M + 325, y - 8, 13, 6, rgb);

  drawCell(p1, M, y - 18, 214, 26, rgb);
  drawTextTop(p1, "14. Asma / Alahan / Reaksi Media Kontras:", M + 4, y - 20, fontBold, 7, rgb);
  drawWrappedTop(p1, values.alahan, M + 6, y - 30, 202, font, 7.5, 9, 1, rgb);

  drawCell(p1, M + 214, y - 18, 142, 26, rgb);
  drawTextTop(p1, "15. Mobile              Ya  /  Tidak", M + 218, y - 24, fontBold, 7.5, rgb);
  if (values.mobile === "Ya") drawChoiceCircle(p1, M + 298, y - 28, 9, 6, rgb);
  if (values.mobile === "Tidak") drawChoiceCircle(p1, M + 325, y - 28, 13, 6, rgb);

  drawCell(p1, RX, y, RIGHT_W, 16, rgb, { fill: rgb(0.95, 0.96, 0.98) });
  drawTextTop(p1, "20. FAKTOR DEDAHAN", RX + 45, y - 4, fontBold, 7.5, rgb);
  drawCell(p1, RX, y - 16, w3, 28, rgb);
  drawTextTop(p1, "kVp", RX + 18, y - 18, fontBold, 7, rgb);
  drawTextTop(p1, values.kvp, RX + 8, y - 30, font, 8, rgb);
  drawCell(p1, RX + w3, y - 16, w3, 28, rgb);
  drawTextTop(p1, "mAs", RX + w3 + 18, y - 18, fontBold, 7, rgb);
  drawTextTop(p1, values.mas, RX + w3 + 8, y - 30, font, 8, rgb);
  drawCell(p1, RX + w3 * 2, y - 16, w3, 28, rgb);
  drawTextTop(p1, "Dos Radiasi", RX + w3 * 2 + 6, y - 18, fontBold, 7, rgb);
  drawTextTop(p1, values.dosRadiasi, RX + w3 * 2 + 6, y - 30, font, 8, rgb);
  y -= r4H;

  const r5H = 34;
  drawCell(p1, M, y, LEFT_W, r5H, rgb);
  drawTextTop(p1, "16. Status Bayaran:", M + 4, y - 4, fontBold, 7.5, rgb);
  drawTextTop(p1, "Warganegara  Ya / Tidak   |   Penjawat Awam  Ya / Tidak   |   FPP  Ya / Tidak", M + 6, y - 18, font, 7.2, rgb);
  if (values.warganegara === "Ya") drawChoiceCircle(p1, M + 57, y - 21, 8, 5.5, rgb);
  if (values.warganegara === "Tidak") drawChoiceCircle(p1, M + 77, y - 21, 12, 5.5, rgb);
  if (values.penjawatAwam === "Ya") drawChoiceCircle(p1, M + 165, y - 21, 8, 5.5, rgb);
  if (values.penjawatAwam === "Tidak") drawChoiceCircle(p1, M + 185, y - 21, 12, 5.5, rgb);
  if (values.fpp === "Ya") drawChoiceCircle(p1, M + 240, y - 21, 8, 5.5, rgb);
  if (values.fpp === "Tidak") drawChoiceCircle(p1, M + 260, y - 21, 12, 5.5, rgb);

  drawCell(p1, RX, y, RIGHT_W, 14, rgb, { fill: rgb(0.95, 0.96, 0.98) });
  drawTextTop(p1, "21. TEMUJANJI PEMERIKSAAN", RX + 32, y - 3, fontBold, 7.2, rgb);
  drawCell(p1, RX, y - 14, RIGHT_W / 2, 20, rgb);
  drawTextTop(p1, `Tarikh: ${formatDateMY(values.temujanjiTarikh)}`, RX + 3, y - 19, font, 7, rgb);
  drawCell(p1, RX + RIGHT_W / 2, y - 14, RIGHT_W / 2, 20, rgb);
  drawTextTop(p1, `Masa: ${values.temujanjiMasa || ""}`, RX + RIGHT_W / 2 + 4, y - 19, font, 7, rgb);
  y -= r5H;

  const r6H = 22;
  drawCell(p1, M, y, LEFT_W, r6H, rgb);
  drawTextTop(
    p1,
    `17. Renal Function   Tarikh: ${formatDateMY(values.renalTarikh) || "-"}   |   Creatinine: ${values.creatinine || "-"}   |   eGFR: ${values.egfr || "-"}`,
    M + 4,
    y - 6,
    fontBold,
    7.3,
    rgb
  );
  drawCell(p1, RX, y, RIGHT_W, r6H, rgb, { fill: rgb(0.95, 0.96, 0.98) });
  drawTextTop(p1, "*22. MEDIA KONTRAS", RX + 45, y - 6, fontBold, 7.5, rgb);
  y -= r6H;

  const r7H = 82;
  drawCell(p1, M, y, LEFT_W, 16, rgb, { fill: rgb(0.95, 0.96, 0.98) });
  drawTextTop(p1, "18. PERKHIDMATAN", M + 132, y - 4, fontBold, 8, rgb);

  drawCell(p1, M, y - 16, LEFT_W, 38, rgb);
  const colW = LEFT_W / 6;
  SERVICES.forEach((srv, idx) => {
    const row = Math.floor(idx / 6);
    const col = idx % 6;
    const sx = M + col * colW + 4;
    const sy = y - 22 - row * 17;
    const label = ["MMG", "Media Imej", "Digitize Image", "Pelaporan"].includes(srv) ? `*${srv}` : srv;
    drawTextTop(p1, label, sx, sy, fontBold, 6.7, rgb);
    if (values.perkhidmatan.includes(srv)) {
      drawChoiceCircle(p1, sx + 18, sy - 3, 20, 7, rgb);
    }
  });

  drawCell(p1, M, y - 54, LEFT_W, 28, rgb);
  drawTextTop(p1, "Bahagian Pemeriksaan:", M + 4, y - 57, fontBold, 7.5, rgb);
  drawWrappedTop(p1, values.bahagianPemeriksaan, M + 6, y - 67, LEFT_W - 12, font, 8, 9.5, 1, rgb);

  drawCell(p1, RX, y, RIGHT_W, 42, rgb);
  drawTextTop(p1, `Jenama: ${values.jenamaKontras || ""}`, RX + 4, y - 6, font, 7.5, rgb);
  drawTextTop(p1, `Isipadu Media Kontras: ${values.isipaduKontras ? `${values.isipaduKontras} ml` : ""}`, RX + 4, y - 22, font, 7.5, rgb);

  drawCell(p1, RX, y - 42, RIGHT_W, 40, rgb);
  drawTextTop(p1, "KOMEN:", RX + 4, y - 45, fontBold, 7.5, rgb);
  drawWrappedTop(p1, values.komenPejabat, RX + 4, y - 55, RIGHT_W - 8, font, 7.5, 9, 2, rgb);
  y -= r7H;

  const r8H = 148;
  drawCell(p1, M, y, W, r8H, rgb);
  drawTextTop(p1, "RINGKASAN KLINIKAL", M + 215, y - 5, fontBold, 8.5, rgb);
  drawWrappedTop(p1, values.ringkasanKlinikal, M + 8, y - 20, W - 16, font, 8.5, 11, 7, rgb);
  drawTextTop(p1, `Nama / Cop Pakar / Pegawai Perubatan: ${values.pegawaiPemohon || ""}`, M + 8, y - 116, fontBold, 7.5, rgb);
  drawTextTop(p1, `Tarikh / Masa : ${formatDateTimeMY(values.tarikhMasaMohon) || "-"}`, M + 8, y - 130, fontBold, 7.5, rgb);
  y -= r8H + 10;

  const notes = [
    "*13. Mengandung - Sila lengkapkan Borang Keizinan Pesakit Mengandung Atau Kemungkinan Hamil Menjalani Prosedur Radiologi.",
    "*22. Media Kontras - Sila lengkapkan Borang Keizinan Bagi Pesakit Menjalani Prosedur Radiologi Yang Memerlukan Suntikan Media Kontras.",
    "*MMG - Sila lengkapkan Borang Soal Selidik MMG.",
    "*Media Imej / Digitize Image / Pelaporan - Sila nyatakan sebab permohonan di ruang Ringkasan Klinikal.",
  ];
  notes.forEach((n, idx) => drawTextTop(p1, n, M, y - idx * 10, font, 6.8, rgb));
  p1.drawText("1/2", { x: A4_W / 2 - 6, y: 18, size: 8, font });

  const p2 = pdfDoc.addPage([A4_W, A4_H]);
  let y2 = A4_H - 34;
  drawCell(p2, M, y2, W, 20, rgb, { fill: rgb(0.93, 0.94, 0.96) });
  drawTextTop(p2, "LAPORAN RADIOLOGI", M + 215, y2 - 5, fontBold, 9, rgb);
  y2 -= 20;

  drawCell(p2, M, y2, 340, 22, rgb);
  drawTextTop(p2, `Nama Pesakit: ${values.namaPenuh || ""}`, M + 6, y2 - 6, fontBold, 8, rgb);
  drawCell(p2, M + 340, y2, W - 340, 22, rgb);
  drawTextTop(p2, `No. Pemeriksaan: ${values.noPemeriksaan || ""}`, M + 346, y2 - 6, fontBold, 8, rgb);
  y2 -= 22;

  drawCell(p2, M, y2, 340, 22, rgb);
  drawTextTop(p2, `Jenis Pemeriksaan: ${values.bahagianPemeriksaan || values.perkhidmatan.join(", ")}`, M + 6, y2 - 6, fontBold, 8, rgb);
  drawCell(p2, M + 340, y2, W - 340, 22, rgb);
  drawTextTop(p2, `Tarikh Pemeriksaan: ${formatDateMY(values.tarikhPeriksa)}`, M + 346, y2 - 6, fontBold, 8, rgb);
  y2 -= 22;

  const repH = 650;
  drawCell(p2, M, y2, W, repH, rgb);
  drawWrappedTop(p2, values.laporanRadiologi, M + 10, y2 - 14, W - 20, font, 9.5, 13, 40, rgb);
  drawTextTop(p2, `Tandatangan dan Cop Pakar / Pegawai Perubatan: ${values.pakarRadiologi || ""}`, M + 10, y2 - repH + 34, fontBold, 8, rgb);
  drawTextTop(p2, `Tarikh: ${formatDateMY(values.tarikhLaporan) || ""}`, M + 10, y2 - repH + 20, fontBold, 8, rgb);
  p2.drawText("2/2", { x: A4_W / 2 - 6, y: 18, size: 8, font });
}

// Tindih data terus di atas fail PDF PER.SS-RA301 yang dimuat naik pengguna (100% borang asal)
function overlayUploadedPERSSRA301(pdfDoc, font, fontBold, rgb, values) {
  const pages = pdfDoc.getPages();
  const p1 = pages[0];
  if (!p1) return;

  const { width: W1, height: H1 } = p1.getSize();
  const color = rgb(0.03, 0.16, 0.45);
  const ptX = (xr) => xr * W1;
  const ptY = (tr) => (1 - tr) * H1;

  const drawAt = (txt, xr, tr, size = 8, bold = false) => {
    if (!txt) return;
    p1.drawText(String(txt), {
      x: ptX(xr),
      y: ptY(tr),
      size,
      font: bold ? fontBold : font,
      color,
    });
  };

  const drawWrappedAt = (txt, xr, tr, maxWidthRatio, size = 8, lineHeight = 10, maxLines = 4) => {
    if (!txt) return;
    const lines = wrapLines(txt, font, size, maxWidthRatio * W1).slice(0, maxLines);
    lines.forEach((line, idx) => {
      p1.drawText(line, {
        x: ptX(xr),
        y: ptY(tr) - idx * lineHeight,
        size,
        font,
        color,
      });
    });
  };

  const circleAt = (xr, tr, rx = 11, ry = 7) => {
    p1.drawEllipse({
      x: ptX(xr),
      y: ptY(tr),
      xScale: rx,
      yScale: ry,
      borderColor: color,
      borderWidth: 1.2,
    });
  };

  drawAt(values.hospitalKlinik, 0.515, 0.080, 8.5, true);
  drawWrappedAt(values.namaPenuh, 0.044, 0.162, 0.41, 8.5, 10, 2);
  drawAt(values.noKp, 0.486, 0.158, 8.5, true);
  drawWrappedAt(values.alamat, 0.044, 0.214, 0.41, 7.5, 9.5, 3);

  if (values.tarikhLahir) {
    const [yyyy, mm, dd] = values.tarikhLahir.split("-");
    drawAt(dd, 0.500, 0.205, 8.5, true);
    drawAt(mm, 0.556, 0.205, 8.5, true);
    drawAt(yyyy, 0.614, 0.205, 8.5, true);
  }

  if (values.jantina === "L") circleAt(0.650, 0.231, 9, 7);
  if (values.jantina === "P") circleAt(0.668, 0.231, 9, 7);

  drawAt(values.noTel, 0.044, 0.264, 8);
  drawAt(values.etnik, 0.304, 0.264, 8);
  drawAt(values.umur ? `${values.umur} thn` : "", 0.486, 0.264, 8);
  drawAt(values.noDaftar, 0.044, 0.292, 8);
  drawAt(values.lokasi, 0.304, 0.292, 7.5);
  drawAt(values.disiplin, 0.486, 0.292, 8);

  drawAt(formatDateMY(values.lmp), 0.165, 0.314, 8);
  if (values.mengandung === "Ya") circleAt(0.630, 0.312, 10, 6.5);
  if (values.mengandung === "Tidak") circleAt(0.662, 0.312, 14, 6.5);

  drawWrappedAt(values.alahan, 0.190, 0.340, 0.27, 7.2, 8.5, 2);
  if (values.mobile === "Ya") circleAt(0.630, 0.338, 10, 6.5);
  if (values.mobile === "Tidak") circleAt(0.662, 0.338, 14, 6.5);

  if (values.warganegara === "Ya") circleAt(0.279, 0.365, 10, 6.5);
  if (values.warganegara === "Tidak") circleAt(0.311, 0.365, 14, 6.5);
  if (values.penjawatAwam === "Ya") circleAt(0.482, 0.365, 10, 6.5);
  if (values.penjawatAwam === "Tidak") circleAt(0.514, 0.365, 14, 6.5);
  if (values.fpp === "Ya") circleAt(0.630, 0.365, 10, 6.5);
  if (values.fpp === "Tidak") circleAt(0.662, 0.365, 14, 6.5);

  drawAt(formatDateMY(values.renalTarikh), 0.220, 0.391, 7.5);
  drawAt(values.creatinine, 0.405, 0.391, 7.5);
  drawAt(values.egfr, 0.595, 0.391, 7.5);

  const serviceCoords = {
    "X-Ray Am": [0.060, 0.452, 16, 11],
    CT: [0.102, 0.452, 11, 8],
    MRI: [0.136, 0.452, 12, 8],
    US: [0.172, 0.452, 11, 8],
    Fluoro: [0.214, 0.452, 16, 8],
    Angio: [0.264, 0.452, 15, 8],
    IR: [0.304, 0.452, 10, 8],
    MMG: [0.348, 0.452, 15, 8],
    BMD: [0.396, 0.452, 14, 8],
    "Media Imej": [0.454, 0.452, 18, 11],
    "Digitize Image": [0.530, 0.452, 22, 11],
    Pelaporan: [0.625, 0.452, 22, 9],
  };
  values.perkhidmatan.forEach((srv) => {
    const c = serviceCoords[srv];
    if (c) circleAt(c[0], c[1], c[2], c[3]);
  });

  drawAt(values.bahagianPemeriksaan, 0.175, 0.483, 8);
  drawWrappedAt(values.ringkasanKlinikal, 0.044, 0.542, 0.90, 8.5, 11, 7);
  drawAt(values.pegawaiPemohon, 0.688, 0.646, 7.5, true);
  drawAt(formatDateTimeMY(values.tarikhMasaMohon), 0.755, 0.668, 7.5);

  drawAt(values.waktuTerima, 0.684, 0.160, 7.5);
  drawAt(values.waktuSelesai, 0.754, 0.160, 7.5);
  drawAt(values.juruXray, 0.824, 0.158, 7.2);
  drawAt(formatDateMY(values.tarikhPeriksa), 0.752, 0.184, 7.5);
  drawAt(values.noPemeriksaan, 0.752, 0.208, 7.5);

  drawAt(values.bilFilem, 0.800, 0.264, 8);
  drawAt(values.bilCd, 0.800, 0.292, 8);
  drawAt(values.kvp, 0.700, 0.348, 7.5);
  drawAt(values.mas, 0.780, 0.348, 7.5);
  drawAt(values.dosRadiasi, 0.865, 0.348, 7.5);
  drawAt(formatDateMY(values.temujanjiTarikh), 0.735, 0.391, 7.5);
  drawAt(values.temujanjiMasa, 0.885, 0.391, 7.5);
  drawAt(values.jenamaKontras, 0.755, 0.448, 7.5);
  drawAt(values.isipaduKontras, 0.855, 0.468, 7.5);
  drawWrappedAt(values.komenPejabat, 0.686, 0.496, 0.27, 7.2, 9, 2);

  if (pages[1]) {
    const p2 = pages[1];
    const { width: W2, height: H2 } = p2.getSize();
    const p2X = (xr) => xr * W2;
    const p2Y = (tr) => (1 - tr) * H2;

    const drawP2 = (txt, xr, tr, size = 8.5, bold = false) => {
      if (!txt) return;
      p2.drawText(String(txt), {
        x: p2X(xr),
        y: p2Y(tr),
        size,
        font: bold ? fontBold : font,
        color,
      });
    };

    drawP2(values.namaPenuh, 0.155, 0.059, 8.5, true);
    drawP2(values.noPemeriksaan, 0.740, 0.059, 8.5);
    drawP2(values.bahagianPemeriksaan || values.perkhidmatan.join(", "), 0.155, 0.077, 8.5);
    drawP2(formatDateMY(values.tarikhPeriksa), 0.740, 0.077, 8.5);

    const repLines = wrapLines(values.laporanRadiologi, font, 9, 0.90 * W2).slice(0, 35);
    repLines.forEach((line, idx) => {
      p2.drawText(line, { x: p2X(0.040), y: p2Y(0.112) - idx * 12, size: 9, font, color });
    });

    drawP2(values.pakarRadiologi, 0.045, 0.865, 8, true);
    drawP2(formatDateMY(values.tarikhLaporan), 0.095, 0.891, 8);
  }
}

// Fungsi Export PDF & Auto-Reset
btnExportPdf.addEventListener("click", async () => {
  if (!window.PDFLib) {
    alert("Pustaka pdf-lib belum dimuatkan. Sila pastikan sambungan internet tersedia kali pertama.");
    return;
  }

  try {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const pdfDoc = uploadedPdfBytes
      ? await PDFDocument.load(uploadedPdfBytes.slice())
      : await PDFDocument.create();

    const data = new FormData(form);

    if (appMode === "acroform") {
      const pdfForm = pdfDoc.getForm();
      scannedFields.forEach((f) => {
        try {
          if (f.type === "checkbox") {
            const cb = pdfForm.getCheckBox(f.name);
            data.get(f.name) ? cb.check() : cb.uncheck();
          } else if (f.type === "select") {
            const dd = pdfForm.getDropdown(f.name);
            if (data.get(f.name)) dd.select(data.get(f.name));
          } else {
            const tf = pdfForm.getTextField(f.name);
            tf.setText(data.get(f.name) || "");
          }
        } catch (_) {}
      });
    } else if (appMode === "kkm") {
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      const values = {
        hospitalKlinik: data.get("hospitalKlinik"),
        namaPenuh: data.get("namaPenuh"),
        noKp: data.get("noKp"),
        alamat: data.get("alamat"),
        tarikhLahir: data.get("tarikhLahir"),
        jantina: data.get("jantina"),
        noTel: data.get("noTel"),
        etnik: data.get("etnik"),
        umur: data.get("umur"),
        noDaftar: data.get("noDaftar"),
        lokasi: data.get("lokasi"),
        disiplin: data.get("disiplin"),
        lmp: data.get("lmp"),
        mengandung: data.get("mengandung"),
        alahan: data.get("alahan"),
        mobile: data.get("mobile"),
        warganegara: data.get("warganegara"),
        penjawatAwam: data.get("penjawatAwam"),
        fpp: data.get("fpp"),
        renalTarikh: data.get("renalTarikh"),
        creatinine: data.get("creatinine"),
        egfr: data.get("egfr"),
        perkhidmatan: data.getAll("perkhidmatan"),
        bahagianPemeriksaan: data.get("bahagianPemeriksaan"),
        ringkasanKlinikal: data.get("ringkasanKlinikal"),
        pegawaiPemohon: data.get("pegawaiPemohon"),
        tarikhMasaMohon: data.get("tarikhMasaMohon"),
        waktuTerima: data.get("waktuTerima"),
        waktuSelesai: data.get("waktuSelesai"),
        juruXray: data.get("juruXray"),
        tarikhPeriksa: data.get("tarikhPeriksa"),
        noPemeriksaan: data.get("noPemeriksaan"),
        bilFilem: data.get("bilFilem"),
        bilCd: data.get("bilCd"),
        kvp: data.get("kvp"),
        mas: data.get("mas"),
        dosRadiasi: data.get("dosRadiasi"),
        temujanjiTarikh: data.get("temujanjiTarikh"),
        temujanjiMasa: data.get("temujanjiMasa"),
        jenamaKontras: data.get("jenamaKontras"),
        isipaduKontras: data.get("isipaduKontras"),
        komenPejabat: data.get("komenPejabat"),
        laporanRadiologi: data.get("laporanRadiologi"),
        pakarRadiologi: data.get("pakarRadiologi"),
        tarikhLaporan: data.get("tarikhLaporan"),
      };

      if (uploadedPdfBytes) {
        overlayUploadedPERSSRA301(pdfDoc, font, fontBold, rgb, values);
      } else {
        buildBuiltInPERSSRA301(pdfDoc, font, fontBold, rgb, values);
      }
    } else if (appMode === "generic") {
      // Tindih teks terus ke atas koordinat (pageIndex, x, y) pada PDF asal
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const pages = pdfDoc.getPages();
      const color = rgb(0.03, 0.16, 0.45);

      scannedFields.forEach((f) => {
        const val = data.get(f.name);
        if (!val || !String(val).trim()) return;
        const targetPage = pages[f.pageIndex] || pages[0];
        if (!targetPage) return;
        const { width } = targetPage.getSize();
        const startX = Math.min(f.x + (f.labelWidth || 80) + 8, width - 120);
        const maxWidth = Math.max(80, width - startX - 24);
        const lines = wrapLines(String(val), font, 9, maxWidth).slice(0, 3);
        lines.forEach((line, idx) => {
          targetPage.drawText(line, {
            x: startX,
            y: f.y - idx * 11,
            size: 9,
            font,
            color,
          });
        });
      });
    }

    const pdfBytesOut = await pdfDoc.save();
    const blob = new Blob([pdfBytesOut], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download =
      appMode === "kkm"
        ? `PER-SS-RA301_${(data.get("namaPenuh") || "BORANG").replace(/\s+/g, "_")}.pdf`
        : `BORANG_TERISI_${Date.now()}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    resetAllData();
    showToast("PDF berjaya dieksport & borang direset automatik.");
  } catch (err) {
    alert("Gagal mengeksport PDF. Sila cuba lagi.");
  }
});

// Mulakan UI pada Langkah 0
updateStepperUI();
