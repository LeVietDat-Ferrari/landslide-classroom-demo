let currentMode = "realtime";
let forecastHour = 24;
let leafletMap = null;
let riskOverlay = null;
let validationPositiveLayer = null;
let validationNegativeLayer = null;
let showValidationPositive = true;
let showValidationNegative = true;
let currentBounds = null;
let currentOverlayOpacity = 0.75;
let legendControl = null;

function byId(id) {
  return document.getElementById(id);
}

function setText(id, value) {
  const el = byId(id);
  if (el) el.textContent = value;
}

function setStatus(message, type) {
  const status = byId("status");
  status.textContent = message || "";
  status.className = "status";
  if (type) status.classList.add(type);
}

function setButtonsDisabled(disabled) {
  byId("refresh-btn").disabled = disabled;
}

function safeNumber(value, digits = 2) {
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(digits) : "---";
}

function withCacheBuster(url) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}t=${Date.now()}`;
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load " + url);
  return response.json();
}

function endpoints() {
  let name = currentMode;
  if (name === "forecast") name = "forecast_h" + String(forecastHour).padStart(3, "0");
  if (name === "validation") name = "validation_2018";
  const base = "./data/" + name + "/";
  return {
    latest: base + "summary.json", overlayPng: base + "overlay.png",
    overlayMeta: base + "map.json",
    rocPng: base + "roc.png"
  };
}

function modeName() {
  if (currentMode === "forecast") return `Forecast +${forecastHour}h`;
  if (currentMode === "validation") return "Validation 2018";
  if (currentMode === "model") return "Model explanation";
  return "Realtime";
}

function initLeafletMap() {
  if (leafletMap) return;

  leafletMap = L.map("leaflet-map", {
    preferCanvas: true,
    zoomControl: true
  }).setView([12.17, 109.20], 12);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(leafletMap);

  addLegendControl();
  setTimeout(() => leafletMap.invalidateSize(), 100);
}

function addLegendControl() {
  if (!leafletMap || legendControl) return;

  legendControl = L.control({ position: "bottomright" });
  legendControl.onAdd = function () {
    const div = L.DomUtil.create("div", "legend");
    div.innerHTML = `
      <div class="legend-title">P_failure</div>
      <div class="legend-bar"></div>
      <div class="legend-scale"><span>0</span><span>0.5</span><span>1</span></div>
    `;
    return div;
  };
  legendControl.addTo(leafletMap);
}

function normalizeBounds(meta) {
  let bounds = meta.bounds;
  if (!Array.isArray(bounds) && meta.south !== undefined) {
    bounds = [[meta.south, meta.west], [meta.north, meta.east]];
  }

  if (!Array.isArray(bounds) || bounds.length !== 2) {
    throw new Error("Overlay metadata contains invalid bounds.");
  }

  const south = Number(bounds[0][0]);
  const west = Number(bounds[0][1]);
  const north = Number(bounds[1][0]);
  const east = Number(bounds[1][1]);

  if (![south, west, north, east].every(Number.isFinite)) {
    throw new Error("Overlay bounds contain a nonnumeric value.");
  }

  if (south >= north || west >= east) {
    throw new Error("Invalid overlay bounds.");
  }

  return [[south, west], [north, east]];
}

function updateDownloadLinks() {
  if (currentMode === "model") return;

  const ep = endpoints();
  const pngLink = byId("png-download");
  const rocLink = byId("roc-download");

  if (pngLink) pngLink.href = withCacheBuster(ep.overlayPng);
  if (rocLink && ep.rocPng) rocLink.href = withCacheBuster(ep.rocPng);
}

function updateMapMeta(meta, bounds) {
  const metaBox = byId("map-meta");
  metaBox.innerHTML =
    "CRS web: " + (meta.crs || "EPSG:4326") + "<br />" +
    "South: " + bounds[0][0].toFixed(6) + "<br />" +
    "West: " + bounds[0][1].toFixed(6) + "<br />" +
    "North: " + bounds[1][0].toFixed(6) + "<br />" +
    "East: " + bounds[1][1].toFixed(6);
}

function fitStudyArea() {
  if (!leafletMap || !currentBounds) {
    setStatus("Study area bounds are not available yet.", "warning");
    return;
  }

  setTimeout(() => {
    leafletMap.invalidateSize();
    leafletMap.fitBounds(currentBounds, {
      padding: [30, 30],
      animate: true,
      maxZoom: 14
    });
  }, 100);
}

function clearValidationPointsLayer() {
  [validationPositiveLayer, validationNegativeLayer].forEach((layer) => {
    if (layer && leafletMap && leafletMap.hasLayer(layer)) {
      leafletMap.removeLayer(layer);
    }
  });

  validationPositiveLayer = null;
  validationNegativeLayer = null;
}

function syncValidationPointVisibility() {
  if (!leafletMap) return;

  if (validationPositiveLayer) {
    if (currentMode === "validation" && showValidationPositive) {
      if (!leafletMap.hasLayer(validationPositiveLayer)) validationPositiveLayer.addTo(leafletMap);
    } else if (leafletMap.hasLayer(validationPositiveLayer)) {
      leafletMap.removeLayer(validationPositiveLayer);
    }
  }

  if (validationNegativeLayer) {
    if (currentMode === "validation" && showValidationNegative) {
      if (!leafletMap.hasLayer(validationNegativeLayer)) validationNegativeLayer.addTo(leafletMap);
    } else if (leafletMap.hasLayer(validationNegativeLayer)) {
      leafletMap.removeLayer(validationNegativeLayer);
    }
  }
}

function addValidationPointsLayer() {
  clearValidationPointsLayer();
  if (currentMode !== "validation" || !leafletMap) return;

  const bounds = [[12.135823822792453, 109.16896041363822], [12.20616322218246, 109.22474505501636]];
  const directory = "./data/validation_2018/";
  validationPositiveLayer = L.imageOverlay(directory + "landslide.png", bounds, {zIndex: 3});
  validationNegativeLayer = L.imageOverlay(directory + "non-landslide.png", bounds, {zIndex: 2});
  syncValidationPointVisibility();
}

async function updateLeafletOverlay() {
  initLeafletMap();
  const ep = endpoints();
  const meta = await fetchJson(ep.overlayMeta);

  if (meta.status === "error") {
    throw new Error(meta.message || "Could not retrieve overlay metadata.");
  }

  const bounds = normalizeBounds(meta);
  currentBounds = bounds;

  if (riskOverlay) leafletMap.removeLayer(riskOverlay);

  riskOverlay = L.imageOverlay(withCacheBuster(ep.overlayPng), bounds, {
    opacity: currentOverlayOpacity,
    interactive: false
  });

  riskOverlay.on("load", () => fitStudyArea());
  riskOverlay.on("error", () => setStatus("Could not load the PNG overlay.", "error"));
  riskOverlay.addTo(leafletMap);

  updateMapMeta(meta, bounds);
  addValidationPointsLayer();
  fitStudyArea();
}

function updateInfoCards(data) {
  setText("mode-label", modeName());
  setText("event", data.event || "---");

  const rainfall = data.rainfall || {};
  setText("rainfall", safeNumber(rainfall.accumulated_rainfall, 2));
  setText("duration", rainfall.duration !== undefined ? rainfall.duration : "---");
  setText("intensity", safeNumber(rainfall.intensity, 2));
  setText("rain-source", rainfall.source || "---");
  setText("forecast-time", rainfall.forecast_time || rainfall.end_time || "---");

  const summary = (data.risk && data.risk.summary) ? data.risk.summary : {};
  setText("max-p", safeNumber(summary.max_p_failure, 3));
  setText("mean-p", safeNumber(summary.mean_p_failure, 3));
  setText("p03", safeNumber(summary.percent_p_failure_gt_0_3, 1) + "%");
  setText("p05", safeNumber(summary.percent_p_failure_gt_0_5, 1) + "%");
  setText("p07", safeNumber(summary.percent_p_failure_gt_0_7, 1) + "%");
  setText("area", safeNumber(summary.area_km2, 2) + " km²");
}

function resetValidationRocPanel() {
  setText("auc-dynamic", "---");
  setText("auc-static", "---");
  setText("val-positive", "---");
  setText("val-negative", "---");
  setText("val-samples", "---");

  const img = byId("roc-image");
  if (img) {
    img.removeAttribute("src");
    img.classList.add("hidden");
  }
}

async function updateValidationRocPanel(data) {
  resetValidationRocPanel();

  if (currentMode !== "validation") {
    clearValidationPointsLayer();
    return;
  }

  const metrics = data.validation_metrics;
  const dynamic = metrics.dynamic_pf_model || {};
  const staticModel = metrics.static_station_model || {};

  setText("auc-dynamic", dynamic.available ? safeNumber(dynamic.auc, 3) : "---");
  setText("auc-static", staticModel.available ? safeNumber(staticModel.auc, 3) : "---");
  setText("val-positive", dynamic.n_positive !== undefined ? dynamic.n_positive : "---");
  setText("val-negative", dynamic.n_negative !== undefined ? dynamic.n_negative : "---");
  setText("val-samples", dynamic.n_samples !== undefined ? dynamic.n_samples : "---");

  if (metrics.roc_available) {
    const img = byId("roc-image");
    if (img) {
      img.src = withCacheBuster(endpoints().rocPng);
      img.classList.remove("hidden");
    }
  }
}

async function loadCurrentModeLatest() {
  if (currentMode === "model") return;

  setButtonsDisabled(true);
  setStatus("Loading the latest results...", "");

  try {
    const data = await fetchJson(endpoints().latest);
    if (data.status === "error") {
      setStatus(data.message, "error");
      return;
    }

    updateInfoCards(data);
    updateDownloadLinks();
    await updateLeafletOverlay();
    await updateValidationRocPanel(data);
    setStatus("Dashboard updated.", "success");
  } catch (error) {
    console.error(error);
    setStatus("Could not load the data or overlay: " + error.message, "error");
  } finally {
    setButtonsDisabled(false);
  }
}

function switchMode(mode) {
  currentMode = mode;

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.mode === mode);
  });

  document.querySelectorAll(".validation-only").forEach((el) => {
    el.classList.toggle("hidden", mode !== "validation");
  });

  setText("mode-badge", modeName());
  setText("mode-label", modeName());

  const forecastControl = byId("forecast-control");
  if (forecastControl) forecastControl.classList.toggle("hidden", mode !== "forecast");

  const mapPanel = byId("map-panel");
  const modelPanel = byId("model-panel");
  const runBtn = byId("run-btn");

  if (mode !== "validation") {
    clearValidationPointsLayer();
    resetValidationRocPanel();
  }

  if (mode === "model") {
    mapPanel.classList.add("hidden");
    modelPanel.classList.remove("hidden");
    if (runBtn) runBtn.disabled = true;
    setStatus("This tab describes the model workflow.", "success");
    return;
  }

  mapPanel.classList.remove("hidden");
  modelPanel.classList.add("hidden");


  updateDownloadLinks();
  loadCurrentModeLatest();
}

function onForecastHourChange() {
  const selector = byId("forecast-hour");
  forecastHour = Number(selector.value);
  setText("mode-badge", modeName());
  setText("mode-label", modeName());
  updateDownloadLinks();
  loadCurrentModeLatest();
}


function setupValidationPointToggles() {
  const positiveCheckbox = byId("show-positive-points");
  const negativeCheckbox = byId("show-negative-points");

  if (positiveCheckbox) {
    showValidationPositive = positiveCheckbox.checked;
    positiveCheckbox.addEventListener("change", () => {
      showValidationPositive = positiveCheckbox.checked;
      syncValidationPointVisibility();
    });
  }

  if (negativeCheckbox) {
    showValidationNegative = negativeCheckbox.checked;
    negativeCheckbox.addEventListener("change", () => {
      showValidationNegative = negativeCheckbox.checked;
      syncValidationPointVisibility();
    });
  }
}

function setupOpacitySlider() {
  const slider = byId("opacity-slider");
  const value = byId("opacity-value");
  if (!slider) return;

  slider.addEventListener("input", () => {
    currentOverlayOpacity = Number(slider.value);
    if (value) value.textContent = Math.round(currentOverlayOpacity * 100) + "%";
    if (riskOverlay) riskOverlay.setOpacity(currentOverlayOpacity);
  });
}

window.addEventListener("load", () => {
  initLeafletMap();
  setupOpacitySlider();
  setupValidationPointToggles();
  switchMode("realtime");
});

window.addEventListener("resize", () => {
  if (leafletMap) leafletMap.invalidateSize();
});
