(() => {
  "use strict";

  const CENTER = { lat: 19.240062121941655, lon: -99.15352442037137 };
  const TARGET_CCTS = ["09DES0029M", "09DES4029N", "09DES0155J", "09DES0125P", "09DES4125Q"];
  const ALLOWED_MODALITIES = ["DES", "DTV", "DST"];
  const NEAR_DISTANCE_KM = 0.05;
  const TURN_COLORS = {
    "MATUTINO": "#1479b8",
    "VESPERTINO": "#e28b20",
    "NOCTURNO": "#6053a6",
    "JORNADA AMPLIADA": "#14866d",
    "TIEMPO COMPLETO": "#b84865"
  };

  const numberFormatter = new Intl.NumberFormat("es-MX");
  const collator = new Intl.Collator("es-MX", { sensitivity: "base" });
  const rawSchools = Array.isArray(window.SECUNDARIAS_DATA) ? window.SECUNDARIAS_DATA : [];
  const schools = rawSchools
    .filter(school => ALLOWED_MODALITIES.includes(school.modalidad))
    .map(school => ({
      ...school,
      distanceKm: haversineKm(CENTER.lat, CENTER.lon, Number(school.lat), Number(school.lon))
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm || collator.compare(a.escuela, b.escuela));
  const targetSchools = TARGET_CCTS
    .map(cct => schools.find(school => school.cct === cct))
    .filter(Boolean)
    .sort((a, b) => a.distanceKm - b.distanceKm);
  const nearestTarget = targetSchools[0];
  const initialRadiusKm = nearestTarget?.distanceKm || 0;
  const availableTurns = [...new Set(schools.map(school => school.turno).filter(Boolean))].sort(collator.compare);

  const state = {
    radiusKm: initialRadiusKm,
    stepIndex: 0,
    distanceSteps: [initialRadiusKm],
    modalities: new Set(ALLOWED_MODALITIES),
    turns: new Set(availableTurns),
    visibleSchools: [],
    listQuery: "",
    timer: null,
    speed: 700,
    selectedCct: null
  };

  let map;
  let radiusCircle;
  let schoolLayer;
  let targetLayer;
  let canvasRenderer;
  let markerByCct = new Map();
  let targetMarkerByCct = new Map();

  const el = id => document.getElementById(id);
  const formatNumber = value => numberFormatter.format(Number(value) || 0);

  document.addEventListener("DOMContentLoaded", initialize);

  function initialize() {
    if (targetSchools.length !== TARGET_CCTS.length) {
      el("mapStatus").textContent = `Sólo se localizaron ${targetSchools.length} de las 5 escuelas señaladas.`;
    }
    populateFilters();
    renderNearestReference();
    renderTargetSchoolList();
    bindControls();
    initializeSearch();
    initializeMap();
    rebuildDistanceSteps({ reset: true });
    updateView({ redrawMap: true });
  }

  function initializeMap() {
    if (!window.L || schools.length === 0) {
      el("mapError").hidden = false;
      el("mapStatus").textContent = schools.length === 0
        ? "No hay secundarias DES, DTV o DST con coordenadas disponibles."
        : "El componente cartográfico no pudo cargarse.";
      return;
    }

    map = L.map("map", { zoomControl: true, preferCanvas: true }).setView([CENTER.lat, CENTER.lon], 13);
    canvasRenderer = L.canvas({ padding: 0.5 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(map);

    if (window.ALCALDIAS_GEOJSON) {
      L.geoJSON(window.ALCALDIAS_GEOJSON, {
        interactive: false,
        style: { color: "#234f75", weight: 1.15, opacity: 0.72, fillColor: "#dbe8f2", fillOpacity: 0.07 }
      }).addTo(map);
    }

    const centerIcon = L.divIcon({
      className: "",
      html: '<div class="origin-marker" aria-hidden="true"></div>',
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
    L.marker([CENTER.lat, CENTER.lon], { icon: centerIcon, zIndexOffset: 1200 })
      .addTo(map)
      .bindPopup("<strong>Punto de partida</strong><br><small>19.240062, −99.153524</small>");

    radiusCircle = L.circle([CENTER.lat, CENTER.lon], {
      radius: state.radiusKm * 1000,
      color: "#0f4c81",
      weight: 2,
      opacity: 0.9,
      fillColor: "#3d8fc3",
      fillOpacity: 0.12,
      interactive: false
    }).addTo(map);
    schoolLayer = L.layerGroup().addTo(map);
    targetLayer = L.layerGroup().addTo(map);
    renderTargetMarkers();
  }

  function renderTargetMarkers() {
    if (!targetLayer) return;
    targetLayer.clearLayers();
    targetMarkerByCct = new Map();
    targetSchools.forEach((school, index) => {
      L.polyline([[CENTER.lat, CENTER.lon], [school.lat, school.lon]], {
        color: "#a7362d", weight: 1.2, opacity: 0.45, dashArray: "5 7", interactive: false
      }).addTo(targetLayer);
      const icon = L.divIcon({
        className: "",
        html: `<div class="target-marker${index === 0 ? " is-nearest" : ""}" aria-hidden="true"><span>${index + 1}</span></div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      });
      const marker = L.marker([school.lat, school.lon], { icon, zIndexOffset: 1000 - index })
        .bindPopup(targetPopup(school, index === 0))
        .on("click", () => selectTargetSchool(school))
        .addTo(targetLayer);
      targetMarkerByCct.set(school.cct, marker);
    });
  }

  function populateFilters() {
    el("modalityOptions").innerHTML = ALLOWED_MODALITIES.map(modality => `
      <label class="filter-option"><input type="checkbox" name="modality" value="${modality}" checked><span>${modality}</span></label>`).join("");
    el("turnOptions").innerHTML = availableTurns.map(turn => `
      <label class="filter-option"><input type="checkbox" name="turn" value="${escapeAttribute(turn)}" checked><span>${escapeHtml(titleCase(turn))}</span></label>`).join("");
    syncFilterUI("modality", state.modalities, ALLOWED_MODALITIES, "modalityAll");
    syncFilterUI("turn", state.turns, availableTurns, "turnAll");
  }

  function renderNearestReference() {
    if (!nearestTarget) return;
    el("nearestSchoolName").textContent = nearestTarget.escuela;
    el("nearestSchoolCct").textContent = nearestTarget.cct;
    el("nearestSchoolDistance").textContent = `${nearestTarget.distanceKm.toFixed(3)} km`;
    el("initialRadiusLabel").textContent = `Inicial: ${nearestTarget.distanceKm.toFixed(3)} km`;
  }

  function renderTargetSchoolList() {
    el("targetSchoolList").innerHTML = targetSchools.map((school, index) => `
      <button class="target-school-card${index === 0 ? " is-nearest" : ""}" type="button" data-cct="${escapeAttribute(school.cct)}">
        <span class="target-order">${index + 1}</span>
        <span class="target-school-copy">
          <strong>${escapeHtml(school.escuela)}</strong>
          <small>${escapeHtml(school.cct)} · ${escapeHtml(school.modalidad)} · ${escapeHtml(titleCase(school.turno))}</small>
          ${index === 0 ? '<em>Radio inicial de referencia</em>' : ""}
        </span>
        <span class="target-distance">${school.distanceKm.toFixed(3)} km</span>
      </button>`).join("");
    el("targetSchoolList").querySelectorAll("button[data-cct]").forEach(button => {
      button.addEventListener("click", () => {
        const school = targetSchools.find(item => item.cct === button.dataset.cct);
        if (school) selectTargetSchool(school);
      });
    });
  }

  function bindControls() {
    el("radiusSlider").addEventListener("input", event => applyStep(Number(event.target.value)));
    el("previousSchoolBtn").addEventListener("click", () => applyStep(state.stepIndex - 1));
    el("nextSchoolBtn").addEventListener("click", () => applyStep(state.stepIndex + 1));
    el("modalityFilterGroup").addEventListener("change", event => handleMultiFilterChange(event, "modality", state.modalities, ALLOWED_MODALITIES, "modalityAll"));
    el("turnFilterGroup").addEventListener("change", event => handleMultiFilterChange(event, "turn", state.turns, availableTurns, "turnAll"));

    el("speedSelect").addEventListener("change", event => {
      state.speed = Number(event.target.value);
      if (state.timer) { stopPlayback(); startPlayback(); }
    });
    el("playBtn").addEventListener("click", () => state.timer ? stopPlayback() : startPlayback());
    el("resetBtn").addEventListener("click", resetAll);
    el("visibleSearch").addEventListener("input", event => { state.listQuery = normalize(event.target.value); renderSchoolList(); });
    el("fitRadiusBtn").addEventListener("click", fitToRadius);
    el("fitTargetsBtn").addEventListener("click", fitToTargets);
    el("homeViewBtn").addEventListener("click", () => map?.setView([CENTER.lat, CENTER.lon], 14));
    el("fullscreenBtn").addEventListener("click", toggleFullscreen);
    bindDrawer("filtersToggle", "filtersPanel", "closeFilters");
    bindDrawer("summaryToggle", "summaryPanel", "closeSummary");
    el("backdrop").addEventListener("click", closeDrawers);
  }

  function handleMultiFilterChange(event, name, selectedSet, allValues, masterId) {
    stopPlayback();
    if (event.target.id === masterId) {
      selectedSet.clear();
      if (event.target.checked) allValues.forEach(value => selectedSet.add(value));
    } else if (event.target.name === name) {
      event.target.checked ? selectedSet.add(event.target.value) : selectedSet.delete(event.target.value);
    } else {
      return;
    }
    if (selectedSet.size === 0) allValues.forEach(value => selectedSet.add(value));
    syncFilterUI(name, selectedSet, allValues, masterId);
    rebuildDistanceSteps({ reset: true });
    updateView({ redrawMap: true });
  }

  function syncFilterUI(name, selectedSet, allValues, masterId) {
    const master = el(masterId);
    master.checked = selectedSet.size === allValues.length;
    master.indeterminate = selectedSet.size > 0 && selectedSet.size < allValues.length;
    document.querySelectorAll(`input[name="${name}"]`).forEach(input => { input.checked = selectedSet.has(input.value); });
  }

  function eligibleSchools() {
    return schools.filter(school => state.modalities.has(school.modalidad) && state.turns.has(school.turno));
  }

  function rebuildDistanceSteps({ reset = false, targetRadius = state.radiusKm } = {}) {
    const distances = eligibleSchools()
      .map(school => school.distanceKm)
      .filter(distance => distance > initialRadiusKm + 1e-9)
      .sort((a, b) => a - b);
    const clustered = [];
    if (distances.length) {
      let clusterStart = distances[0];
      let clusterEnd = distances[0];
      for (const distance of distances.slice(1)) {
        if (distance - clusterStart <= NEAR_DISTANCE_KM) clusterEnd = distance;
        else { clustered.push(clusterEnd); clusterStart = distance; clusterEnd = distance; }
      }
      clustered.push(clusterEnd);
    }
    const targetDistances = targetSchools.map(school => school.distanceKm).filter(distance => distance > initialRadiusKm + 1e-9);
    state.distanceSteps = [initialRadiusKm, ...clustered, ...targetDistances]
      .sort((a, b) => a - b)
      .filter((distance, index, values) => index === 0 || Math.abs(distance - values[index - 1]) > 1e-7);
    if (reset) state.stepIndex = 0;
    else {
      const nextIndex = state.distanceSteps.findIndex(distance => distance >= targetRadius - 1e-9);
      state.stepIndex = nextIndex === -1 ? state.distanceSteps.length - 1 : nextIndex;
    }
    state.radiusKm = state.distanceSteps[state.stepIndex] || initialRadiusKm;
    const slider = el("radiusSlider");
    slider.max = String(Math.max(0, state.distanceSteps.length - 1));
    slider.value = String(state.stepIndex);
    el("lastSchoolDistance").textContent = `Final: ${(state.distanceSteps.at(-1) || initialRadiusKm).toFixed(2)} km`;
  }

  function applyStep(index) {
    const maximum = state.distanceSteps.length - 1;
    state.stepIndex = Math.max(0, Math.min(maximum, index));
    state.radiusKm = state.distanceSteps[state.stepIndex] || initialRadiusKm;
    updateView({ redrawMap: true });
  }

  function jumpToRadius(radius) {
    stopPlayback();
    const exactIndex = state.distanceSteps.findIndex(distance => Math.abs(distance - radius) < 1e-7);
    if (exactIndex >= 0) applyStep(exactIndex);
    else {
      state.distanceSteps.push(radius);
      state.distanceSteps.sort((a, b) => a - b);
      applyStep(state.distanceSteps.findIndex(distance => Math.abs(distance - radius) < 1e-7));
      el("radiusSlider").max = String(state.distanceSteps.length - 1);
    }
  }

  function resetAll() {
    stopPlayback();
    state.modalities = new Set(ALLOWED_MODALITIES);
    state.turns = new Set(availableTurns);
    state.listQuery = "";
    state.selectedCct = null;
    el("visibleSearch").value = "";
    syncFilterUI("modality", state.modalities, ALLOWED_MODALITIES, "modalityAll");
    syncFilterUI("turn", state.turns, availableTurns, "turnAll");
    rebuildDistanceSteps({ reset: true });
    updateView({ redrawMap: true });
    map?.setView([CENTER.lat, CENTER.lon], 13);
  }

  function updateView({ redrawMap }) {
    state.visibleSchools = eligibleSchools().filter(school => school.distanceKm <= state.radiusKm + 1e-9);
    const radiusLabel = state.radiusKm.toFixed(3);
    const maximumStep = state.distanceSteps.length - 1;
    el("radiusValue").textContent = radiusLabel;
    el("mapRadiusValue").textContent = radiusLabel;
    el("radiusSlider").value = String(state.stepIndex);
    el("radiusSlider").setAttribute("aria-valuetext", `${radiusLabel} kilómetros`);
    el("stepIndicator").textContent = state.stepIndex === 0 ? `Radio inicial · 0 de ${maximumStep}` : `${state.stepIndex} de ${maximumStep}`;
    el("previousSchoolBtn").disabled = state.stepIndex === 0;
    el("nextSchoolBtn").disabled = state.stepIndex >= maximumStep;

    const totals = state.visibleSchools.reduce((acc, school) => {
      acc.alcaldias.add(school.alcaldia);
      acc.modalities.add(school.modalidad);
      return acc;
    }, { alcaldias: new Set(), modalities: new Set() });

    el("totalSchools").textContent = formatNumber(state.visibleSchools.length);
    el("summaryCount").textContent = formatNumber(state.visibleSchools.length);
    el("summaryAlcaldias").textContent = formatNumber(totals.alcaldias.size);
    el("summaryModalities").textContent = formatNumber(totals.modalities.size);
    el("mapStatus").textContent = `${formatNumber(state.visibleSchools.length)} secundarias · ${radiusLabel} km`;
    renderLegend();
    renderSchoolList();
    highlightReachedTargets();
    if (redrawMap) renderMapSchools();
  }

  function renderMapSchools() {
    if (!map || !schoolLayer || !radiusCircle) return;
    radiusCircle.setRadius(state.radiusKm * 1000);
    schoolLayer.clearLayers();
    markerByCct = new Map();
    state.visibleSchools.filter(school => !TARGET_CCTS.includes(school.cct)).forEach(school => {
      const selected = state.selectedCct === school.cct;
      const marker = L.circleMarker([school.lat, school.lon], {
        renderer: canvasRenderer,
        radius: selected ? 7 : 5,
        color: selected ? "#082946" : "#ffffff",
        weight: selected ? 3 : 1.4,
        fillColor: turnColor(school.turno),
        fillOpacity: 0.92
      });
      marker.bindTooltip(`${escapeHtml(school.escuela)} · ${school.distanceKm.toFixed(3)} km`, { direction: "top", opacity: 0.96 });
      marker.bindPopup(schoolPopup(school));
      marker.on("click", () => { state.selectedCct = school.cct; highlightListCard(school.cct); });
      marker.addTo(schoolLayer);
      markerByCct.set(school.cct, marker);
    });
  }

  function highlightReachedTargets() {
    el("targetSchoolList").querySelectorAll("button[data-cct]").forEach(button => {
      const school = targetSchools.find(item => item.cct === button.dataset.cct);
      button.classList.toggle("is-reached", Boolean(school && school.distanceKm <= state.radiusKm + 1e-9));
    });
  }

  function renderLegend() {
    const counts = new Map();
    state.visibleSchools.forEach(school => counts.set(school.turno, (counts.get(school.turno) || 0) + 1));
    el("turnLegend").innerHTML = Object.keys(TURN_COLORS).filter(turn => state.turns.has(turn)).map(turn => `
      <div class="legend-item"><span class="legend-label"><span class="legend-color" style="background:${TURN_COLORS[turn]}"></span>${escapeHtml(titleCase(turn))}</span><span class="legend-count">${formatNumber(counts.get(turn) || 0)}</span></div>`).join("");
  }

  function renderSchoolList() {
    const filtered = state.listQuery
      ? state.visibleSchools.filter(school => normalize(`${school.escuela} ${school.cct} ${school.alcaldia} ${school.turno} ${school.modalidad}`).includes(state.listQuery))
      : state.visibleSchools;
    el("listMatchCount").textContent = state.listQuery ? `${formatNumber(filtered.length)} coincidencias` : "";
    if (!filtered.length) {
      el("schoolList").innerHTML = `<div class="empty-list">${state.visibleSchools.length ? "Ninguna escuela coincide con la búsqueda." : "No hay secundarias dentro del radio con los filtros seleccionados."}</div>`;
      return;
    }
    el("schoolList").innerHTML = filtered.map(school => `
      <button class="school-card${TARGET_CCTS.includes(school.cct) ? " is-target-school" : ""}" type="button" data-cct="${escapeAttribute(school.cct)}" style="--turn-color:${turnColor(school.turno)}">
        <div class="school-card-top"><h3>${escapeHtml(school.escuela)}</h3><span class="school-distance">${school.distanceKm.toFixed(3)} km</span></div>
        <div class="school-card-meta"><span>${escapeHtml(school.cct)}</span><span>${escapeHtml(school.modalidad)}</span><span>${escapeHtml(titleCase(school.turno))}</span><span>${escapeHtml(titleCase(school.alcaldia))}</span></div>
      </button>`).join("");
    el("schoolList").querySelectorAll(".school-card").forEach(card => card.addEventListener("click", () => selectSchool(card.dataset.cct)));
  }

  function initializeSearch() {
    const input = el("globalSearch");
    const results = el("searchResults");
    input.addEventListener("input", () => {
      const query = normalize(input.value);
      if (query.length < 2) { results.classList.remove("visible"); results.innerHTML = ""; return; }
      const matches = schools.filter(school => normalize(`${school.escuela} ${school.cct}`).includes(query)).slice(0, 10);
      results.innerHTML = matches.length ? matches.map(school => `
        <button class="search-result-item" type="button" data-cct="${escapeAttribute(school.cct)}"><strong>${escapeHtml(school.escuela)}</strong><span>${escapeHtml(school.cct)} · ${escapeHtml(school.modalidad)} · ${escapeHtml(titleCase(school.turno))} · ${school.distanceKm.toFixed(3)} km</span></button>`).join("") : '<div class="search-empty">No se encontraron secundarias DES, DTV o DST.</div>';
      results.classList.add("visible");
      results.querySelectorAll("button[data-cct]").forEach(button => button.addEventListener("click", () => {
        const school = schools.find(item => item.cct === button.dataset.cct);
        if (school) revealSchool(school);
        input.value = "";
        results.classList.remove("visible");
      }));
    });
    document.addEventListener("click", event => { if (!event.target.closest(".search-box")) results.classList.remove("visible"); });
  }

  function revealSchool(school) {
    if (!state.modalities.has(school.modalidad)) { state.modalities.add(school.modalidad); syncFilterUI("modality", state.modalities, ALLOWED_MODALITIES, "modalityAll"); }
    if (!state.turns.has(school.turno)) { state.turns.add(school.turno); syncFilterUI("turn", state.turns, availableTurns, "turnAll"); }
    rebuildDistanceSteps({ targetRadius: school.distanceKm });
    jumpToRadius(school.distanceKm);
    state.selectedCct = school.cct;
    updateView({ redrawMap: true });
    map?.setView([school.lat, school.lon], 15);
    requestAnimationFrame(() => (targetMarkerByCct.get(school.cct) || markerByCct.get(school.cct))?.openPopup());
    highlightListCard(school.cct);
  }

  function selectTargetSchool(school) {
    jumpToRadius(school.distanceKm);
    state.selectedCct = school.cct;
    updateView({ redrawMap: true });
    map?.setView([school.lat, school.lon], 15);
    requestAnimationFrame(() => targetMarkerByCct.get(school.cct)?.openPopup());
    highlightListCard(school.cct);
  }

  function selectSchool(cct) {
    const school = state.visibleSchools.find(item => item.cct === cct);
    if (!school) return;
    state.selectedCct = cct;
    map?.setView([school.lat, school.lon], Math.max(map.getZoom(), 14));
    (targetMarkerByCct.get(cct) || markerByCct.get(cct))?.openPopup();
    highlightListCard(cct);
    closeDrawers();
  }

  function highlightListCard(cct) {
    document.querySelectorAll(".school-card").forEach(card => card.classList.toggle("selected", card.dataset.cct === cct));
    document.querySelectorAll(".target-school-card").forEach(card => card.classList.toggle("selected", card.dataset.cct === cct));
    document.querySelector(`.school-card[data-cct="${cssEscape(cct)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function startPlayback() {
    if (state.stepIndex >= state.distanceSteps.length - 1) applyStep(0);
    el("playBtn").classList.add("is-playing");
    el("playBtn").setAttribute("aria-pressed", "true");
    el("playLabel").textContent = "Pausar";
    state.timer = window.setInterval(() => {
      if (state.stepIndex >= state.distanceSteps.length - 1) { stopPlayback(); return; }
      applyStep(state.stepIndex + 1);
    }, state.speed);
  }

  function stopPlayback() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
    el("playBtn").classList.remove("is-playing");
    el("playBtn").setAttribute("aria-pressed", "false");
    el("playLabel").textContent = "Reproducir";
  }

  function fitToRadius() {
    if (!map || !radiusCircle) return;
    map.fitBounds(radiusCircle.getBounds(), { padding: [32, 32], maxZoom: 15 });
  }

  function fitToTargets() {
    if (!map || !targetSchools.length) return;
    map.fitBounds(L.latLngBounds([[CENTER.lat, CENTER.lon], ...targetSchools.map(school => [school.lat, school.lon])]), { padding: [35, 35] });
  }

  function schoolPopup(school) {
    return `<div class="popup-title"><strong>${escapeHtml(school.escuela)}</strong></div><div class="popup-subtitle">${escapeHtml(school.cct)} · ${escapeHtml(school.modalidad)} · ${escapeHtml(titleCase(school.turno))} · ${school.distanceKm.toFixed(3)} km</div><div class="popup-grid"><span>Alcaldía</span><strong>${escapeHtml(titleCase(school.alcaldia))}</strong></div>`;
  }

  function targetPopup(school, nearest) {
    return `<div class="popup-title"><strong>${escapeHtml(school.escuela)}</strong></div><div class="popup-subtitle">Escuela señalada${nearest ? " · Radio inicial" : ""}</div><div class="popup-grid"><span>CCT</span><strong>${escapeHtml(school.cct)}</strong><span>Distancia</span><strong class="popup-total">${school.distanceKm.toFixed(3)} km</strong><span>Modalidad</span><strong>${escapeHtml(school.modalidad)}</strong><span>Turno</span><strong>${escapeHtml(titleCase(school.turno))}</strong></div>`;
  }

  function bindDrawer(toggleId, panelId, closeId) {
    el(toggleId).addEventListener("click", () => {
      const panel = el(panelId);
      const willOpen = !panel.classList.contains("open");
      closeDrawers();
      panel.classList.toggle("open", willOpen);
      el(toggleId).setAttribute("aria-expanded", String(willOpen));
      el("backdrop").hidden = !willOpen;
      setTimeout(() => map?.invalidateSize(false), 260);
    });
    el(closeId).addEventListener("click", closeDrawers);
  }

  function closeDrawers() {
    el("filtersPanel").classList.remove("open");
    el("summaryPanel").classList.remove("open");
    el("filtersToggle").setAttribute("aria-expanded", "false");
    el("summaryToggle").setAttribute("aria-expanded", "false");
    el("backdrop").hidden = true;
    setTimeout(() => map?.invalidateSize(false), 260);
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  }

  function turnColor(turn) { return TURN_COLORS[turn] || "#64748b"; }
  function titleCase(value) { return String(value || "").toLocaleLowerCase("es-MX").replace(/(^|\s)\S/g, char => char.toLocaleUpperCase("es-MX")); }
  function normalize(value) { return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase(); }
  function escapeHtml(value) { return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;"); }
  function escapeAttribute(value) { return escapeHtml(value).replaceAll("`", "&#096;"); }
  function cssEscape(value) { return window.CSS?.escape ? window.CSS.escape(String(value)) : String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&"); }
  function haversineKm(lat1, lon1, lat2, lon2) { const R = 6371.0088; const toRad = degree => degree * Math.PI / 180; const dLat = toRad(lat2 - lat1); const dLon = toRad(lon2 - lon1); const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(a)); }
})();
