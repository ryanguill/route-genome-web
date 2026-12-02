"use strict";

const $ = (id) => document.getElementById(id);
const workerUrl = new URL("worker.js", document.currentScript.src);
const num = new Intl.NumberFormat("en-US");
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const scientific = new Intl.NumberFormat("en-US", { notation: "scientific", maximumSignificantDigits: 3 });
const colors = {
  ink: "#edf4ff", muted: "#a8bad4", route: "#7aa9ff", best: "#ff7489",
  optimal: "#78e6c0", average: "#b2a3e8", fresh: "#ffad76", exploration: "#bd9aff",
};
const populationPageSize = 24;
const optimumToleranceKm = 1e-6;
const baselineDetail = "Focus a city triplet to find its stop on the map.";
const radians = Math.PI / 180;
const originLat = 37.5 * radians;
const meridian = -96;
const cone = (Math.sin(29.5 * radians) + Math.sin(45.5 * radians)) / 2;
const albersC = Math.cos(29.5 * radians) ** 2 + 2 * cone * Math.sin(29.5 * radians);
const albersR = (lat) => Math.sqrt(albersC - 2 * cone * Math.sin(lat)) / cone;
const originR = albersR(originLat);

function project(lon, lat) {
  const angle = (lon - meridian) * radians * cone;
  const radius = albersR(lat * radians);
  return [radius * Math.sin(angle), radius * Math.cos(angle) - originR];
}

const states = stateBoundaries.map((state) => state.map((ring) => ring.map(([lon, lat]) => project(lon, lat))));
const mapBounds = states.flat(2).reduce(([minX, minY, maxX, maxY], [x, y]) => [
  Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y),
], [Infinity, Infinity, -Infinity, -Infinity]);

function newRun() {
  return { cities: new Map(), cityOrder: [], frames: [], births: new Map(), version: 0 };
}

function readRow(run, raw) {
  const line = raw.replace(/\r$/, "");
  if (!line) return;
  if (!run.version) {
    if (!/^gats-replay\t[234]$/.test(line)) throw new Error("Choose a version 2, 3, or 4 GATS replay.");
    run.version = Number(line.at(-1));
    return;
  }
  const [kind, ...cells] = line.split("\t");
  if (kind === "C" && cells.length === 5 && !run.frames.length) {
    const [id, name, state, rawLat, rawLon] = cells;
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (!/^[A-Z]{3}$/.test(id) || !name || run.cities.has(id) || !rawLat || !rawLon ||
        !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error("The replay has an invalid city row.");
    }
    const city = { id, name, state, lon, lat, point: project(lon, lat) };
    run.cities.set(id, city);
    run.cityOrder.push(city);
    return;
  }
  if (kind === "O" && run.version >= 3 && !run.frames.length && !run.optimum) {
    const [rawKm, rawAdjustment, route] = cells;
    const [km, adjustment] = [Number(rawKm), Number(rawAdjustment)];
    if (!(km > 0) || !Number.isFinite(km) || !rawAdjustment || !Number.isFinite(adjustment) ||
        route?.length !== run.cityOrder.length || !isPhenotype(route, run)) {
      throw new Error("The replay has an invalid optimal tour.");
    }
    const ids = [...route].map((letter) => run.cityOrder[routeIndex(letter)]?.id);
    if (ids.some((id) => !id)) throw new Error("The optimal tour includes an unknown city.");
    run.optimum = { km, adjustment, chromosome: decodeChromosome(run, ids.join("-"), 0) };
    return;
  }
  if (kind === "P" && run.version >= 3) {
    const frame = run.frames.at(-1);
    const [generation, ...routes] = cells;
    if (!frame || frame.gen !== Number(generation) || frame.population?.generation === frame.gen ||
        !routes.length || routes.some((route) => !isPhenotype(route, run))) {
      throw new Error("The replay has an invalid population snapshot.");
    }
    run.population = frame.population = { generation: frame.gen, routes };
    return;
  }
  if (kind !== "G" || cells.length !== (run.version >= 3 ? 12 : 10) || !run.cities.size) {
    throw new Error("The replay has an invalid row.");
  }
  const metrics = cells.slice(0, 6).concat(cells.slice(7, 9));
  const [gen, best, mean, meanCoverage, maxCoverage, km, leaderScore, leaderKm] = metrics.map(Number);
  if (metrics.some((value) => !value || !Number.isFinite(Number(value))) || gen !== run.frames.length + 1) {
    throw new Error("The replay has an invalid generation row.");
  }

  const previous = run.frames.at(-1);
  const leader = decodeChromosome(run, cells[9], gen);
  const chromosome = cells[6] ? (cells[6] === cells[9] ? leader : decodeChromosome(run, cells[6], gen)) : previous?.chromosome;
  if (!chromosome) throw new Error("The first generation needs a winning chromosome.");
  const shortestKm = cells[10] ? Number(cells[10]) : undefined;
  const shortestGeneration = cells[11] ? Number(cells[11]) : 0;
  if ((shortestKm === undefined) !== (shortestGeneration === 0) ||
      (shortestKm !== undefined && !(shortestKm > 0 && Number.isFinite(shortestKm))) ||
      !Number.isInteger(shortestGeneration) || shortestGeneration < 0 || shortestGeneration > gen) {
    throw new Error("The replay has an invalid complete-tour record.");
  }
  if (run.optimum && !run.optimalGeneration && Math.abs(shortestKm - run.optimum.km) <= optimumToleranceKm) {
    run.optimalGeneration = shortestGeneration;
  }
  run.maxFitness = Math.max(run.maxFitness ?? 1, best, mean);
  if (shortestKm !== undefined) run.firstCompleteGeneration ??= gen;
  run.frames.push({
    gen, best, mean, meanCoverage, maxCoverage, km, chromosome, leader, leaderScore, leaderKm,
    shortestKm, shortestGeneration, population: run.population,
  });
}

function routeIndex(letter) {
  const code = letter.charCodeAt(0);
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  return -1;
}

function isPhenotype(route, run) {
  const maxCities = run.version >= 4 ? 52 : 26;
  const count = run.cityOrder.length;
  if (count > maxCities) return false;
  let low = 0;
  let high = 0;
  for (const letter of route) {
    const city = routeIndex(letter);
    if (city < 0 || city >= count) return false;
    const bit = 1 << city;
    if (city < 32) {
      if (low & bit) return false;
      low |= bit;
    } else {
      if (high & bit) return false;
      high |= bit;
    }
  }
  return true;
}

function decodeChromosome(run, source, gen) {
  const genes = source.split("-");
  if (genes.some((gene) => !/^[A-Z]{3}$/.test(gene))) throw new Error("The replay has an invalid triplet.");
  const stops = new Map();
  for (const gene of genes) {
    if (run.cities.has(gene) && !stops.has(gene)) stops.set(gene, stops.size + 1);
  }
  return { genes, stops, gen };
}

function parseReplay(contents) {
  const run = newRun();
  for (const line of contents.split("\n")) readRow(run, line);
  if (!run.frames.length) throw new Error("The replay contains no generations.");
  run.total = run.frames.length;
  return run;
}

function canvasContext(id) {
  const canvas = $(id);
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const scaledWidth = Math.max(1, Math.round(width * ratio));
  const scaledHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== scaledWidth || canvas.height !== scaledHeight) {
    canvas.width = scaledWidth;
    canvas.height = scaledHeight;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function trace(ctx, points) {
  points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
}

function cartesian(city) {
  const lon = city.lon * radians;
  const lat = city.lat * radians;
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
}

function greatCircle(from, to, pixel) {
  const a = cartesian(from);
  const b = cartesian(to);
  const angle = Math.acos(Math.max(-1, Math.min(1, a.reduce((sum, n, i) => sum + n * b[i], 0))));
  if (angle < 1e-6 || angle > Math.PI - 1e-6) return [pixel(from.point), pixel(to.point)];
  const points = [];
  for (let i = 0; i <= 18; i++) {
    const wa = Math.sin(angle * (1 - i / 18));
    const wb = Math.sin(angle * i / 18);
    const [x, y, z] = a.map((n, j) => n * wa + b[j] * wb);
    points.push(pixel(project(Math.atan2(y, x) / radians, Math.atan2(z, Math.hypot(x, y)) / radians)));
  }
  return points;
}

let run;
let index = 0;
let activeCity;
let lastMapDraw;
let explorationLayer;
let denseLabelLayout;
let mapHitPoints = [];
const missingRingMarkers = new Map();
let populationPage = 0;
let displayedPopulation;
let displayedPopulationPage;
let liveWorker;
let previewWorker;
let pendingMapView = 0;
let following = false;
let playing = false;
let previousTime = 0;
let playbackAnimation;
let playbackCursor = 0;
let displayedChromosome;
let scheduledRender;

const birthInspector = new BirthInspector({
  selectRecord: openBirthRecord,
  highlightCity: setActiveCity,
  close: () => {
    setActiveCity(undefined);
    $("explain-birth").focus();
  },
});

function openBirthRecord(generation, reveal) {
  const trace = run.births.get(generation);
  if (!trace) return;
  stopPlayback();
  setFollowing(false);
  seek(generation - 1);
  birthInspector.open(run, trace, reveal);
}

$("explain-birth").addEventListener("click", () => openBirthRecord(run.frames[index].chromosome.gen, true));

function drawMap(frame) {
  const canvas = $("map");
  const showBest = $("show-best").checked;
  const tours = [
    ["Optimal tour", frame && run.optimum?.chromosome, colors.optimal, $("show-optimal").checked],
    ["Best so far", frame?.chromosome, colors.best, showBest],
    ["Generation leader", frame?.leader, colors.route, $("show-leader").checked],
  ].filter(([, chromosome, , visible]) => chromosome && visible);
  $("show-optimal").disabled = !frame || !run.optimum;
  $("show-exploration").disabled = !frame?.population;
  const snapshot = $("show-exploration").checked ? frame?.population : undefined;
  $("exploration-note").classList.toggle("reserved", !snapshot);
  const state = [run, ...tours.map(([, chromosome, color]) => chromosome.gen + color),
    snapshot, activeCity, canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio];
  if (lastMapDraw?.length === state.length && lastMapDraw.every((previous, i) => previous === state[i])) return;
  lastMapDraw = state;
  const { ctx, width, height } = canvasContext("map");
  if (!width || !height) return;
  const [left, top, right, bottom] = mapBounds;
  const inset = width > 700 ? 37 : 20;
  const scale = Math.min((width - 2 * inset) / (right - left), (height - 2 * inset) / (bottom - top));
  const pixel = ([x, y]) => [width / 2 + (x - (left + right) / 2) * scale,
    height / 2 + (y - (top + bottom) / 2) * scale];

  ctx.strokeStyle = "#203654";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (let lat = 25; lat <= 55; lat += 5) {
    trace(ctx, Array.from({ length: 41 }, (_, i) => pixel(project(-135 + i * 2, lat))));
  }
  for (let lon = -130; lon <= -60; lon += 10) {
    trace(ctx, Array.from({ length: 17 }, (_, i) => pixel(project(lon, 20 + i * 2.5))));
  }
  ctx.stroke();

  ctx.fillStyle = "#182b45";
  ctx.strokeStyle = "#38516e";
  ctx.lineWidth = 0.9;
  for (const state of states) {
    ctx.beginPath();
    for (const ring of state) {
      trace(ctx, ring.map(pixel));
      ctx.closePath();
    }
    ctx.fill("evenodd");
    ctx.stroke();
  }

  if (snapshot) drawPopulationExploration(ctx, snapshot, pixel, width, height);

  const edges = new Map();
  const stops = new Map();
  const routeLabels = [];
  if (snapshot) routeLabels.push("Population exploration at generation " + snapshot.generation + ". Rarer connections are brighter");
  for (const [name, chromosome, color] of tours) {
    const ids = [...chromosome.stops.keys()];
    routeLabels.push(name + ". " + (ids.map((id) => run.cities.get(id).name).join(", ") || "No cities discovered"));
    ids.forEach((id, i) => {
      stops.set(id, color);
      if (ids.length < 2) return;
      const next = ids[(i + 1) % ids.length];
      const key = id < next ? id + next : next + id;
      if (!edges.has(key)) edges.set(key, { from: id, to: next, colors: new Set() });
      edges.get(key).colors.add(color);
    });
  }
  ctx.lineCap = "round";
  for (const { from, to, colors: sharedColors } of edges.values()) {
    const highlighted = from === activeCity || to === activeCity;
    ctx.beginPath();
    trace(ctx, greatCircle(run.cities.get(from), run.cities.get(to), pixel));
    const width = 2 + (sharedColors.size - 1) * 2;
    ctx.lineWidth = width + (highlighted ? 5 : 2);
    ctx.strokeStyle = "rgba(10, 18, 33, 0.86)";
    ctx.stroke();
    if (highlighted) {
      ctx.lineWidth = width + 3;
      ctx.strokeStyle = colors.fresh;
      ctx.stroke();
    }
    let stroke = width;
    for (const color of sharedColors) {
      ctx.lineWidth = stroke;
      ctx.strokeStyle = color;
      ctx.stroke();
      stroke -= 2;
    }
  }

  mapHitPoints = [];
  const cities = [...run.cities.values()];
  cities.sort((a, b) => Number(stops.has(a.id)) - Number(stops.has(b.id)));
  for (const city of cities) {
    const [x, y] = pixel(city.point);
    const visited = stops.has(city.id);
    const emphasis = activeCity === city.id;
    const size = emphasis ? 6.3 : visited ? 4.7 : 3.55;
    mapHitPoints.push({ city, x, y });
    if (emphasis) {
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, 2 * Math.PI);
      ctx.fillStyle = "rgba(255, 173, 118, .25)";
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fillStyle = emphasis ? colors.fresh : stops.get(city.id) ?? "#182b45";
    ctx.strokeStyle = emphasis || visited ? "#0b172a" : "#8ba4c7";
    ctx.lineWidth = 1.35;
    ctx.fill();
    ctx.stroke();
  }

  const missing = frame && showBest ? mapHitPoints.filter(({ city }) => !frame.chromosome.stops.has(city.id)) : [];
  drawMissingRings(missing);
  drawMapLabels(ctx, width, height, stops);
  if (missing.length) {
    routeLabels.push("Missing from best tour. " + missing.map(({ city }) => city.name + ", " + city.state).join("; "));
  }
  const locations = !frame ? [...run.cities.values()].map((city) => city.name + ", " + city.state).join("; ") : "";
  canvas.setAttribute("aria-label", frame ? "Tour comparison. " + routeLabels.join(". ")
    : "Lower 48 challenge. All 48 locations. " + locations);
}

function countPopulationLinks(routes, cityCount) {
  const counts = new Uint32Array(cityCount * cityCount);
  for (const route of routes) {
    if (route.length < 2) continue;
    let previous = routeIndex(route.at(-1));
    // A two-city round trip uses one undirected link twice. Count it once.
    const edges = route.length === 2 ? 1 : route.length;
    for (let i = 0; i < edges; i++) {
      const current = routeIndex(route[i]);
      counts[Math.min(previous, current) * cityCount + Math.max(previous, current)]++;
      previous = current;
    }
  }
  const links = [];
  counts.forEach((count, key) => {
    if (count) links.push({ key, count, from: Math.floor(key / cityCount), to: key % cityCount });
  });
  return links.sort((a, b) => b.count - a.count);
}

function drawPopulationExploration(ctx, snapshot, pixel, width, height) {
  const ratio = window.devicePixelRatio || 1;
  if (explorationLayer?.run !== run || explorationLayer.width !== width ||
      explorationLayer.height !== height || explorationLayer.ratio !== ratio) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const layerContext = canvas.getContext("2d");
    layerContext.setTransform(ratio, 0, 0, ratio, 0, 0);
    explorationLayer = { run, width, height, ratio, canvas, layerContext, paths: new Map() };
  }
  const { canvas, layerContext, paths } = explorationLayer;
  if (explorationLayer.snapshot !== snapshot) {
    explorationLayer.snapshot = snapshot;
    const links = countPopulationLinks(snapshot.routes, run.cityOrder.length);
    // Dense populations can contain hundreds of distinct links. Keep their
    // accumulated brightness below that of the highlighted tours.
    const density = Math.sqrt(Math.min(1, 96 / links.length));
    layerContext.clearRect(0, 0, width, height);
    layerContext.strokeStyle = colors.exploration;
    layerContext.lineWidth = 1;
    for (const { key, count, from, to } of links) {
      let path = paths.get(key);
      if (!path) {
        path = new Path2D();
        trace(path, greatCircle(run.cityOrder[from], run.cityOrder[to], pixel));
        paths.set(key, path);
      }
      layerContext.globalAlpha = density * (0.06 + 0.44 * (1 - (count / snapshot.routes.length) ** 0.35));
      layerContext.stroke(path);
    }
  }
  ctx.drawImage(canvas, 0, 0, width, height);
}

function drawMissingRings(points) {
  const overlay = $("missing-rings");
  const missingIds = new Set(points.map(({ city }) => city.id));
  for (const [id, marker] of missingRingMarkers) {
    if (!missingIds.has(id)) {
      marker.remove();
      missingRingMarkers.delete(id);
    }
  }
  for (const { city, x, y } of points) {
    let marker = missingRingMarkers.get(city.id);
    if (!marker) {
      marker = document.createElement("span");
      marker.className = "missing-ring";
      marker.dataset.city = city.id;
      overlay.append(marker);
      missingRingMarkers.set(city.id, marker);
    }
    marker.style.left = x + "px";
    marker.style.top = y + "px";
  }
}

function drawMapLabels(ctx, width, height, stops) {
  const dense = run.cityOrder.length > 26;
  const fontSize = dense ? (width < 600 ? 9 : 10) : 11;
  ctx.font = `600 ${fontSize}px "Avenir Next", Avenir, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  // Keep dense labels anchored across generations. Recompute only on resize,
  // a map change, or hover, when the city under the pointer takes priority.
  let labels;
  if (dense && denseLabelLayout?.run === run && denseLabelLayout.width === width &&
      denseLabelLayout.height === height && denseLabelLayout.activeCity === activeCity) {
    labels = denseLabelLayout.labels;
  } else {
    const labeled = [...mapHitPoints].sort((a, b) => Number(b.city.id === activeCity) - Number(a.city.id === activeCity)
      || (dense ? a.city.id.localeCompare(b.city.id) : Number(stops.has(b.city.id)) - Number(stops.has(a.city.id))));
    const boxes = [];
    labels = [];

    for (const point of labeled) {
      const { city, x, y } = point;
      if (!dense && city.id !== activeCity && (width < 425 || !stops.has(city.id))) continue;
      const labelWidth = ctx.measureText(city.name).width;
      const options = [[x + 8, y - 9], [x - labelWidth - 8, y - 9], [x + 8, y + 10], [x - labelWidth - 8, y + 10]];
      if (dense) {
        options.push([x - labelWidth / 2, y - 15], [x - labelWidth / 2, y + 15]);
        for (const gap of [17, 24, 32]) {
          for (const direction of [-1, 1]) {
            options.push([x + gap, y + direction * 10], [x - labelWidth - gap, y + direction * 10],
              [x - labelWidth / 2, y + direction * gap]);
          }
        }
      }
      for (const [lx, ly] of options) {
        const box = { left: lx - 2, right: lx + labelWidth + 2, top: ly - fontSize / 2 - 2, bottom: ly + fontSize / 2 + 2 };
        const overlapsBox = boxes.some((other) => box.left < other.right && box.right > other.left &&
          box.top < other.bottom && box.bottom > other.top);
        const overlapsDot = mapHitPoints.some((other) => other !== point &&
          other.x + 6 > box.left && other.x - 6 < box.right && other.y + 6 > box.top && other.y - 6 < box.bottom);
        if (box.left < 2 || box.right > width - 2 || box.top < 2 || box.bottom > height - 2 || overlapsBox || overlapsDot) continue;
        boxes.push(box);
        const toX = Math.max(lx, Math.min(x, lx + labelWidth));
        labels.push({ point, lx, ly, toX, leader: Math.hypot(toX - x, ly - y) > 18 });
        break;
      }
    }
    if (dense) denseLabelLayout = { run, width, height, activeCity, labels };
  }

  ctx.lineWidth = 0.8;
  ctx.strokeStyle = "#8ba4c788";
  ctx.beginPath();
  for (const { point, ly, toX, leader } of labels) {
    if (!leader) continue;
    const angle = Math.atan2(ly - point.y, toX - point.x);
    ctx.moveTo(point.x + Math.cos(angle) * 6, point.y + Math.sin(angle) * 6);
    ctx.lineTo(toX - Math.cos(angle) * 2, ly - Math.sin(angle) * 2);
  }
  ctx.stroke();

  ctx.lineWidth = 3.2;
  ctx.strokeStyle = "rgba(14, 26, 47, .96)";
  for (const { point: { city }, lx, ly } of labels) {
    ctx.strokeText(city.name, lx, ly);
    ctx.fillStyle = city.id === activeCity ? colors.fresh
      : dense && !stops.has(city.id) && !run.preview ? colors.muted : colors.ink;
    ctx.fillText(city.name, lx, ly);
  }
}

function chartInsets(expanded) {
  return expanded ? { left: 52, right: 18, top: 18, bottom: 29 }
    : { left: 33, right: 7, top: 14, bottom: 11 };
}

function drawChart(id, coverage, expanded = false) {
  const { ctx, width, height } = canvasContext(id);
  const insets = chartInsets(expanded);
  const { left, top } = insets;
  const right = width - insets.right;
  const bottom = height - insets.bottom;
  if (run.preview || !run.frames.length || right <= left || bottom <= top) return;
  const frames = run.frames;
  const count = run.total || frames.length;
  const max = coverage ? run.cities.size : run.maxFitness;
  const x = (i) => left + (right - left) * i / Math.max(1, count - 1);
  const y = (value) => bottom - (bottom - top) * Math.min(1, Math.max(0, value / max));
  const keyA = coverage ? "maxCoverage" : "best";
  const keyB = coverage ? "meanCoverage" : "mean";
  const optimum = coverage ? undefined : run.optimum;

  ctx.font = expanded ? "12px monospace" : "10px monospace";
  ctx.textBaseline = "middle";
  for (const factor of expanded ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]) {
    const value = max * factor;
    const label = value >= 1000 ? Math.round(value / 1000) + "k" : Math.round(value);
    const row = y(value);
    ctx.strokeStyle = "#35445c";
    ctx.beginPath();
    trace(ctx, [[left, row], [right, row]]);
    ctx.stroke();
    ctx.fillStyle = colors.muted;
    ctx.fillText(label, 0, row);
  }
  if (expanded) {
    const intervals = count === 1 ? 0 : Math.min(count - 1, width < 500 ? 3 : 6);
    for (let tick = 0; tick <= intervals; tick++) {
      const frameIndex = intervals ? Math.round(tick * (count - 1) / intervals) : 0;
      const xTick = x(frameIndex);
      ctx.fillStyle = colors.muted;
      ctx.textAlign = tick === 0 ? "left" : tick === intervals ? "right" : "center";
      ctx.fillText(num.format(frameIndex + 1), xTick, bottom + 15);
    }
    ctx.textAlign = "left";
  }
  if (optimum) {
    const optimumY = y(optimum.km - optimum.adjustment);
    ctx.strokeStyle = "#9cebd7";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    trace(ctx, [[left, optimumY], [right, optimumY]]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const sampleEvery = Math.max(1, Math.floor(count / Math.max(1, right - left)));
  const series = [
    [(frame) => frame[keyB], colors.average, 0],
    [(frame) => frame[keyA], coverage ? colors.route : colors.best, 0],
  ];
  if (optimum) {
    // A complete route's weighted distance uses the chart's fitness scale.
    if (run.firstCompleteGeneration) {
      series.push([(frame) => frame.shortestKm - optimum.adjustment, colors.optimal, run.firstCompleteGeneration - 1]);
    }
  }
  for (const [value, color, start] of series) {
    ctx.strokeStyle = color;
    ctx.lineWidth = expanded ? 2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x(start), y(value(frames[start])));
    for (let i = start + sampleEvery; i < frames.length; i += sampleEvery) ctx.lineTo(x(i), y(value(frames[i])));
    ctx.lineTo(x(frames.length - 1), y(value(frames.at(-1))));
    ctx.stroke();
  }

  ctx.strokeStyle = colors.fresh;
  ctx.lineWidth = 1;
  ctx.beginPath();
  trace(ctx, [[x(index), top], [x(index), bottom]]);
  ctx.stroke();
  ctx.fillStyle = colors.fresh;
  ctx.beginPath();
  ctx.arc(x(index), y(frames[index][keyA]), 3.1, 0, Math.PI * 2);
  ctx.fill();

  if (optimum && run.optimalGeneration) {
    const hitX = x(run.optimalGeneration - 1);
    const hitY = y(optimum.km - optimum.adjustment);
    ctx.strokeStyle = colors.optimal;
    ctx.fillStyle = colors.optimal;
    ctx.beginPath();
    trace(ctx, [[hitX, top], [hitX, hitY]]);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hitX, hitY, 3.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = hitX > (left + right) / 2 ? "right" : "left";
    ctx.fillText("Optimal · " + num.format(run.optimalGeneration), hitX + (ctx.textAlign === "right" ? -4 : 4), top);
    ctx.textAlign = "left";
  }
}

function setActiveCity(id) {
  if (activeCity === id || !run) return;
  activeCity = id;
  const frame = run.preview ? undefined : visibleFrame();
  drawMap(run.frames[index]);
  updateGeneDetail(frame);
}

function updateGeneDetail(frame) {
  const city = run.cities.get(activeCity);
  const order = frame?.chromosome.stops.get(activeCity);
  $("gene-detail").textContent = city
    ? `${city.id} · ${city.name}, ${city.state}${!frame ? "" : order
      ? " · stop " + order + " of " + frame.chromosome.stops.size : " · undiscovered"}`
    : run.preview ? "Hover or tap a city to identify it." : baselineDetail;
  for (const button of $("genes").querySelectorAll("button")) {
    button.classList.toggle("active", button.dataset.city === activeCity);
  }
}

function renderGenome(frame) {
  if (displayedChromosome !== frame.chromosome) {
    const focusedCity = document.activeElement?.dataset.city;
    const fragment = document.createDocumentFragment();
    const seen = new Set();
    for (const id of frame.chromosome.genes) {
      const city = run.cities.get(id);
      const cell = document.createElement(city ? "button" : "span");
      cell.className = "gene";
      cell.textContent = id;
      if (city) {
        const duplicate = seen.has(id);
        seen.add(id);
        cell.type = "button";
        cell.dataset.city = id;
        cell.classList.add(duplicate ? "repeat" : "coding");
        cell.setAttribute("aria-label", `${id}, ${city.name}, ${duplicate ? "duplicate" : "stop " + frame.chromosome.stops.get(id)}`);
      }
      fragment.append(cell);
    }
    $("genes").replaceChildren(fragment);
    displayedChromosome = frame.chromosome;
    if (focusedCity) $("genes").querySelector(`[data-city="${focusedCity}"]`)?.focus({ preventScroll: true });
  }
  updateGeneDetail(frame);
}

function visibleFrame() {
  const frame = run.frames[index];
  return $("route-mode").value === "leader"
    ? { ...frame, chromosome: frame.leader, km: frame.leaderKm, best: frame.leaderScore }
    : frame;
}

function render() {
  if (!run) return;
  for (const id of ["restart", "timeline", "route-mode"]) {
    $(id).disabled = Boolean(run.preview);
  }
  $("play").disabled = Boolean(run.preview) || (Boolean(liveWorker) && following);
  $("speed").disabled = Boolean(run.preview || liveWorker);
  if (run.preview) {
    $("explain-birth").classList.add("reserved");
    $("explain-birth").disabled = true;
    $("generation").textContent = "—";
    $("total").textContent = "";
    $("record").textContent = "Run live to evolve a tour.";
    $("fitness-label").textContent = "Best fitness";
    $("genome-title").textContent = "Winning chromosome";
    $("timeline").max = $("timeline").value = 1;
    $("timeline").removeAttribute("aria-valuetext");
    $("coverage").textContent = "0 / " + run.cities.size;
    $("distance").textContent = $("fitness").textContent = "—";
    $("genes").replaceChildren();
    updateGeneDetail();
    renderBenchmark({});
    renderTourSearch();
    renderPopulation();
    renderCharts();
    drawMap();
    return;
  }
  if (!run.frames.length) return;
  const frame = visibleFrame();
  const leaderMode = $("route-mode").value === "leader";
  const total = run.total || run.frames.length;
  $("generation").textContent = num.format(frame.gen);
  $("total").textContent = "/ " + num.format(total);
  $("record").textContent = leaderMode ? "Showing this generation’s fittest individual"
    : "Best fitness recorded in generation " + num.format(frame.chromosome.gen);
  const canExplain = !leaderMode && run.births.has(frame.chromosome.gen);
  $("explain-birth").classList.toggle("reserved", !canExplain);
  $("explain-birth").disabled = !canExplain;
  birthInspector.updateNavigation(run);
  $("fitness-label").textContent = leaderMode ? "Leader fitness" : "Best fitness";
  $("genome-title").textContent = leaderMode ? "Generation leader chromosome" : "Winning chromosome";
  $("timeline").max = run.frames.length;
  $("timeline").value = frame.gen;
  $("timeline").setAttribute("aria-valuetext", "Generation " + frame.gen + " of " + total);
  $("coverage").textContent = frame.chromosome.stops.size + " / " + run.cities.size;
  $("distance").textContent = frame.chromosome.stops.size > 1 ? decimal.format(frame.km) + " km" : "—";
  $("fitness").textContent = decimal.format(frame.best);
  renderBenchmark(frame);
  renderTourSearch(frame.tourSearch);
  renderGenome(frame);
  renderPopulation(frame.population);
  drawMap(run.frames[index]);
  renderCharts();
}

function renderBenchmark(frame) {
  const optimum = run.optimum;
  const label = optimum ? decimal.format(optimum.km) + " km" : "—";
  const reached = Boolean(optimum && run.optimalGeneration && frame.gen >= run.optimalGeneration);
  const accuracy = reached ? 100 : Math.min(99.99, (optimum?.km / frame.shortestKm) * 100);
  $("optimum-distance").textContent = label;
  for (const item of benchmarkSeries) item.classList.toggle("reserved", !optimum);
  for (const value of optimalLegendValues) value.textContent = "Optimal tour · " + label;
  $("accuracy").textContent = optimum && frame.shortestKm ? accuracy.toFixed(2) + "%" : "—";
  $("accuracy-detail").textContent = !optimum ? "No known optimum for this replay." : frame.shortestKm
    ? "Shortest complete tour · " + decimal.format(frame.shortestKm) + " km"
    : "Waiting for a complete tour.";
  $("benchmark").classList.toggle("reached", reached);
  $("optimal-generation").classList.toggle("reserved", !reached);
  $("optimal-generation").disabled = !reached;
  if (reached) $("optimal-generation").textContent = "Optimal tour reached in gen " + num.format(run.optimalGeneration);
}

function prepareTourSearch(cityCount) {
  // Once a start city is fixed, every remaining order is enumerated twice.
  let total = 1n;
  for (let i = 2; i < cityCount; i++) total *= BigInt(i);
  if (cityCount > 2) total /= 2n;
  const digits = total.toString();
  const leading = digits.slice(0, 15);
  const scaleLimit = Math.log10(Number(leading)) + digits.length - leading.length;
  $("possible-tours").textContent = total < 1_000_000n ? num.format(total) : scientific.format(total);
  const fullLabel = digits.length < 100 ? num.format(total) : scientific.format(total);
  $("possible-tours").title = fullLabel;
  $("possible-tours").setAttribute("aria-label", fullLabel);
  const ticks = [];
  const makeTick = (text, position) => {
    const tick = document.createElement("span");
    tick.textContent = text;
    tick.style.left = position + "%";
    return tick;
  };
  ticks.push(makeTick("1", 0));
  const interval = Math.ceil(scaleLimit / 4);
  for (let exponent = interval; exponent > 0 && exponent < scaleLimit - interval / 2; exponent += interval) {
    ticks.push(makeTick("10" + String(exponent).replace(/\d/g, (digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[digit]), exponent / scaleLimit * 100));
  }
  ticks.push(makeTick("All tours", 100));
  $("tour-search-ticks").replaceChildren(...ticks);
  return { total: Number(total), scaleLimit };
}

function renderTourSearch(stats) {
  const { total, scaleLimit } = run.tourSpace;
  const count = stats?.unique ?? 0;
  const prefix = stats?.estimated ? "≈" : "";
  $("unique-tours").textContent = stats ? prefix + num.format(count) : "—";
  $("complete-evaluations").textContent = stats ? num.format(stats.evaluated) : "—";
  $("tour-share").textContent = stats ? prefix + (count ? scientific.format(count / total * 100) : "0") + "%" : "—";
  $("tour-search-marker").hidden = count === 0;
  if (count) $("tour-search-marker").style.left = (scaleLimit ? Math.min(1, Math.log10(count) / scaleLimit) * 100 : 100) + "%";
  $("tour-search-note").textContent = !stats ? "Start a live run to count the tours it tries."
    : stats.estimated ? "Large runs use a bounded-memory estimate."
    : count ? "Cumulative through the selected generation." : "Waiting for the first complete tour.";
}

function renderPopulation(snapshot) {
  if (snapshot === displayedPopulation && populationPage === displayedPopulationPage) return;
  const cards = $("population-cards");
  displayedPopulation = snapshot;
  displayedPopulationPage = populationPage;

  $("population-pages").classList.toggle("reserved", !snapshot);
  if (!snapshot) {
    $("population-prev").disabled = $("population-next").disabled = true;
    $("population-detail").textContent = run.version === 2
      ? "This replay was recorded without population snapshots."
      : "Waiting for the first population snapshot.";
    cards.replaceChildren();
    return;
  }
  const pageCount = Math.ceil(snapshot.routes.length / populationPageSize);
  populationPage = Math.max(0, Math.min(populationPage, pageCount - 1));
  displayedPopulationPage = populationPage;
  const start = populationPage * populationPageSize;
  const end = Math.min(start + populationPageSize, snapshot.routes.length);
  $("population-detail").textContent = "Generation " + num.format(snapshot.generation)
    + " · Showing " + num.format(start + 1) + "–" + num.format(end) + " of " + num.format(snapshot.routes.length);
  $("population-page").textContent = (populationPage + 1) + " / " + pageCount;
  $("population-prev").disabled = populationPage === 0;
  $("population-next").disabled = populationPage + 1 === pageCount;

  const fragment = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const route = snapshot.routes[i];
    const card = document.createElement("article");
    card.className = "population-card";
    const heading = document.createElement("header");
    const name = document.createElement("strong");
    const count = document.createElement("small");
    name.textContent = "Individual " + num.format(i + 1);
    count.textContent = route.length + " / " + run.cityOrder.length;
    heading.append(name, count);
    card.append(heading);

    if (route) {
      const stops = document.createElement("ol");
      for (const letter of route) {
        const stop = document.createElement("li");
        stop.textContent = run.cityOrder[routeIndex(letter)].name;
        stops.append(stop);
      }
      card.append(stops);
    } else {
      const empty = document.createElement("p");
      empty.textContent = "No city genes expressed.";
      card.append(empty);
    }
    fragment.append(card);
  }
  cards.replaceChildren(fragment);
}

function scheduleRender() {
  if (scheduledRender) return;
  scheduledRender = requestAnimationFrame(() => {
    scheduledRender = undefined;
    render();
  });
}

function seek(next) {
  if (!run?.frames.length) return;
  index = Math.max(0, Math.min(run.frames.length - 1, next));
  scheduleRender();
}

function showRun(nextRun, name, frame = 0) {
  birthInspector.hide();
  run = nextRun;
  run.tourSpace = prepareTourSearch(run.cities.size);
  index = frame;
  activeCity = undefined;
  displayedChromosome = undefined;
  displayedPopulationPage = undefined;
  populationPage = 0;
  setSource(name);
  if (chartsDialog.open && !run.frames.length) chartsDialog.close();
  render();
}

function setSource(name) {
  $("source").textContent = $("source").title = name;
}

function setError(message = "") {
  $("error").textContent = message;
  $("error").title = message;
  $("error").hidden = !message;
}

function setFollowing(value) {
  following = value;
  $("follow").hidden = !liveWorker || following;
  $("play").hidden = Boolean(liveWorker) && !following;
  $("play").disabled = Boolean(run?.preview) || (Boolean(liveWorker) && following);
  $("play").textContent = liveWorker && following ? "Live" : playing ? "Pause" : "Play";
  $("speed").disabled = Boolean(run?.preview || liveWorker);
}

function stopPlayback() {
  playing = false;
  cancelAnimationFrame(playbackAnimation);
  $("play").textContent = liveWorker && following ? "Live" : "Play";
}

function showExperimentSettings() {
  const experiment = $("experiment").value;
  for (const fieldset of $("run-settings-form").querySelectorAll("[data-experiments]")) {
    const applicable = fieldset.dataset.experiments.split(" ").includes(experiment);
    fieldset.hidden = !applicable;
    fieldset.disabled = !applicable;
  }
}

$("experiment").addEventListener("change", showExperimentSettings);
$("run-settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!liveWorker) startLiveRun();
});
showExperimentSettings();

function stopLiveRun() {
  liveWorker?.terminate();
  liveWorker = undefined;
  setFollowing(false);
  $("live").textContent = "Run live";
  $("experiment").disabled = false;
  $("map-choice").disabled = false;
  $("run-variables").disabled = false;
  $("live").classList.remove("running");
}

function readSeed(input) {
  if (!input) {
    const [high, low] = crypto.getRandomValues(new Uint32Array(2));
    return ((BigInt(high & 0x7fffffff) << 32n) | BigInt(low)).toString();
  }

  const seed = BigInt(input);
  if (seed !== BigInt.asIntN(64, seed)) {
    throw new Error("Enter a seed between −9223372036854775808 and 9223372036854775807.");
  }
  return seed.toString();
}

function readSettings(form, experiment) {
  const number = (name) => {
    const input = form.elements.namedItem(name);
    return input.matches(":disabled") ? Number(input.defaultValue) : input.valueAsNumber;
  };
  return {
    experiment,
    map: $("map-choice").value,
    seed: readSeed(form.elements.namedItem("seed").value),
    populationSize: number("NUMBER_OF_CHROMOSOMES_PER_GENERATION"),
    generationLimit: number("NUMBER_OF_GENERATIONS_TO_RUN"),
    chromosomeLengthMultiplier: number("CHROMOSOME_LENGTH_MULTIPLIER"),
    mutationPercentages: ["FIRST", "SECOND", "THIRD"].map((ordinal) => number(ordinal + "_MUTATION_PERCENTAGE")),
    shuffleMultiplier: number("CHROMOSOME_SHUFFLE_ODDS_MULTIPLIER"),
    inversionPercentage: number("INVERSION_PERCENTAGE"),
    tournamentSize: number("TOURNAMENT_SIZE"),
    duplicatePenalty: number("DUPLICATE_LOCATION_SCORE_PENALTY"),
    bonuses: ["FIRST", "SECOND", "THIRD"].map((ordinal) => number("SUPER_INDIVIDUAL_BONUS_" + ordinal)),
  };
}

function startLiveRun() {
  if (location.protocol === "file:") {
    setError("Run npm run dev to start a local preview with live simulation.");
    return;
  }
  const form = $("run-settings-form");
  if (!form.checkValidity()) {
    $("run-settings").open = true;
    form.reportValidity();
    return;
  }
  const option = $("experiment").selectedOptions[0];
  let settings;
  try {
    settings = readSettings(form, option.value);
  } catch (error) {
    $("run-settings").open = true;
    setError(error.message);
    return;
  }

  let worker;
  try {
    worker = new Worker(workerUrl, { type: "module" });
  } catch (error) {
    setError(error.message);
    return;
  }

  cancelMapPreview();
  stopPlayback();
  setError();
  liveWorker = worker;
  $("map-choice").disabled = true;
  $("experiment").disabled = true;
  $("run-variables").disabled = true;
  setFollowing(true);
  $("live").textContent = "Stop live run";
  $("live").classList.add("running");
  const incoming = newRun();
  incoming.total = settings.generationLimit;
  incoming.experiment = settings.experiment;
  const mapLabel = settings.map === "states" ? " · Lower 48" : "";
  const description = option.textContent + mapLabel + " · seed " + settings.seed;

  function fail(message) {
    if (liveWorker !== worker) return;
    if (run === incoming) setSource("Run interrupted · " + description);
    setError(message);
    stopLiveRun();
  }

  worker.addEventListener("error", (event) => {
    fail(event.message || "Could not start the browser solver.");
  });
  worker.addEventListener("messageerror", () => fail("Could not read a solver update."));
  worker.addEventListener("message", ({ data }) => {
    if (liveWorker !== worker) return;
    try {
      if (data.type === "error") throw new Error(data.message);
      for (const row of data.rows) readRow(incoming, row);
      if (data.birth) incoming.births.set(data.birth.generation, data.birth);
      if (data.tourSearch) incoming.frames.at(-1).tourSearch = data.tourSearch;

      if (incoming.frames.length) {
        if (run !== incoming) showRun(incoming, "Live · " + description);
        if (following) seek(incoming.frames.length - 1);
        else scheduleRender();
      }
      if (data.done) {
        const last = incoming.frames.at(-1);
        const reachedOptimum = last?.gen === incoming.optimalGeneration;
        if (!last || last.population?.generation !== last.gen || last.gen > incoming.total ||
            (last.gen !== incoming.total && !reachedOptimum)) {
          throw new Error("The solver stopped before completing the run.");
        }
        incoming.total = last.gen;
        render();
        setSource((reachedOptimum ? "Optimum reached" : "Run complete") + " · " + description);
        stopLiveRun();
      }
    } catch (error) {
      fail(error.message);
    }
  });

  worker.postMessage(settings);
}

function play(time) {
  if (!playing) return;
  if (previousTime) {
    playbackCursor += Math.min(150, time - previousTime) * Number($("speed").value) / 1000;
    seek(Math.floor(playbackCursor));
  }
  previousTime = time;
  if (index >= run.frames.length - 1) stopPlayback();
  else playbackAnimation = requestAnimationFrame(play);
}

$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  if (!file) return;
  try {
    const nextRun = parseReplay(await file.text());
    cancelMapPreview();
    stopPlayback();
    stopLiveRun();
    setError();
    showRun(nextRun, file.name);
  } catch (error) {
    setError(error.message);
  } finally {
    $("file").value = "";
  }
});

$("live").addEventListener("click", () => {
  if (liveWorker) {
    stopLiveRun();
    setSource($("source").textContent.replace("Live ·", "Run stopped ·"));
  } else startLiveRun();
});
$("timeline").addEventListener("input", (event) => {
  stopPlayback();
  setFollowing(false);
  seek(Number(event.target.value) - 1);
});
$("restart").addEventListener("click", () => {
  stopPlayback();
  setFollowing(false);
  seek(0);
});
$("follow").addEventListener("click", () => {
  setFollowing(true);
  seek(run.frames.length - 1);
});
$("play").addEventListener("click", () => {
  if (!run?.frames.length) return;
  if (playing) {
    stopPlayback();
    return;
  }
  if (index >= run.frames.length - 1) seek(0);
  playing = true;
  previousTime = 0;
  playbackCursor = index;
  $("play").textContent = "Pause";
  playbackAnimation = requestAnimationFrame(play);
});
$("route-mode").addEventListener("change", scheduleRender);
function scrubTo(next) {
  stopPlayback();
  setFollowing(false);
  seek(next);
}

const chartsDialog = $("charts-dialog");
const chartTriggers = document.querySelectorAll(".chart-trigger");
const chartsTimeline = $("charts-timeline");
for (const [legendId, expandedId] of [["fitness-legend", "expanded-fitness"], ["coverage-legend", "expanded-coverage"]]) {
  const legend = $(legendId).cloneNode(true);
  legend.removeAttribute("id");
  $(expandedId).after(legend);
}
const benchmarkSeries = document.querySelectorAll(".benchmark-series");
const optimalLegendValues = document.querySelectorAll(".optimal-legend-value");

function renderCharts() {
  const ready = !run.preview && run.frames.length > 0;
  for (const trigger of chartTriggers) trigger.disabled = !ready;
  drawChart("fitness-chart", false);
  drawChart("coverage-chart", true);
  if (!chartsDialog.open || !ready) return;
  const frame = run.frames[index];
  const total = run.total || run.frames.length;
  $("charts-generation").textContent = "Generation " + num.format(frame.gen) + " / " + num.format(total);
  chartsTimeline.max = run.frames.length;
  chartsTimeline.value = frame.gen;
  chartsTimeline.setAttribute("aria-valuetext", $("timeline").getAttribute("aria-valuetext"));
  drawChart("expanded-fitness", false, true);
  drawChart("expanded-coverage", true, true);
}

for (const trigger of chartTriggers) {
  trigger.addEventListener("click", () => {
    chartsDialog.showModal();
    renderCharts();
  });
}
chartsTimeline.addEventListener("input", (event) => scrubTo(Number(event.target.value) - 1));
for (const id of ["expanded-fitness", "expanded-coverage"]) {
  $(id).addEventListener("click", (event) => {
    if (!run?.frames.length) return;
    const rect = $(id).getBoundingClientRect();
    const { left, right } = chartInsets(true);
    const fraction = (event.clientX - rect.left - left) / (rect.width - left - right);
    scrubTo(Math.round(fraction * ((run.total || run.frames.length) - 1)));
  });
}
for (const id of ["fitness-chart", "coverage-chart", "expanded-fitness", "expanded-coverage"]) {
  new ResizeObserver(scheduleRender).observe($(id));
}
$("optimal-generation").addEventListener("click", () => scrubTo(run.optimalGeneration - 1));
$("population-prev").addEventListener("click", () => {
  populationPage--;
  scheduleRender();
});
$("population-next").addEventListener("click", () => {
  populationPage++;
  scheduleRender();
});

for (const id of ["show-best", "show-leader", "show-optimal", "show-exploration"]) {
  $(id).addEventListener("change", scheduleRender);
}
function highlightMapCity(event) {
  const rect = $("map").getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  let closest;
  let distance = 16;
  for (const point of mapHitPoints) {
    const candidate = Math.hypot(point.x - x, point.y - y);
    if (candidate < distance) {
      closest = point.city.id;
      distance = candidate;
    }
  }
  setActiveCity(closest);
}
$("map").addEventListener("pointermove", highlightMapCity);
$("map").addEventListener("click", highlightMapCity);
$("map").addEventListener("pointerleave", () => setActiveCity(undefined));
new ResizeObserver(scheduleRender).observe($("map"));
$("genes").addEventListener("pointerover", (event) => setActiveCity(event.target.dataset.city));
$("genes").addEventListener("pointerleave", () => setActiveCity(undefined));
$("genes").addEventListener("focusin", (event) => setActiveCity(event.target.dataset.city));
$("genes").addEventListener("focusout", (event) => setActiveCity(event.relatedTarget?.dataset.city));
let demo;
async function loadDemo() {
  if (demo) return demo;
  const bytes = Uint8Array.from(atob(demoReplayGzip), (value) => value.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const contents = await new Response(stream).text();
  demo = parseReplay(contents);
  return demo;
}

function cancelMapPreview() {
  pendingMapView++;
  previewWorker?.terminate();
  previewWorker = undefined;
}

async function showSelectedMap() {
  const map = $("map-choice").value;
  const settings = $("run-settings-form").elements;
  const defaults = {
    NUMBER_OF_GENERATIONS_TO_RUN: map === "states" ? "2000" : "500",
    CHROMOSOME_SHUFFLE_ODDS_MULTIPLIER: map === "states" ? "0.8" : "2",
  };
  for (const [name, value] of Object.entries(defaults)) {
    const input = settings.namedItem(name);
    const usesDefault = input.value === input.defaultValue;
    input.defaultValue = value;
    if (usesDefault) input.value = value;
  }

  cancelMapPreview();
  stopPlayback();
  setError();
  const view = pendingMapView;
  if (map === "classic") {
    try {
      const classic = await loadDemo();
      if (view === pendingMapView) showRun(classic, "Java demo · seed 42", 54);
    } catch (error) {
      if (view === pendingMapView) setError(error.message);
    }
    return;
  }
  if (location.protocol === "file:") {
    setError("Run npm run dev to preview the Lower 48 challenge.");
    return;
  }
  try {
    const worker = new Worker(workerUrl, { type: "module" });
    previewWorker = worker;
    function fail(message) {
      if (worker !== previewWorker) return;
      cancelMapPreview();
      setError(message);
    }
    worker.addEventListener("error", (event) => fail(event.message || "Could not load the Lower 48 map."));
    worker.addEventListener("messageerror", () => fail("Could not read the Lower 48 map."));
    worker.addEventListener("message", ({ data }) => {
      if (previewWorker !== worker) return;
      try {
        if (data.type === "error") throw new Error(data.message);
        if (data.type !== "preview") return;
        const preview = newRun();
        for (const row of data.rows) readRow(preview, row);
        if (preview.cities.size !== 48) throw new Error("The Lower 48 map is incomplete.");
        preview.preview = true;
        cancelMapPreview();
        showRun(preview, "Lower 48 challenge");
      } catch (error) {
        fail(error.message);
      }
    });
    worker.postMessage({ type: "preview", map: "states" });
  } catch (error) {
    setError(error.message);
  }
}

$("map-choice").addEventListener("change", showSelectedMap);
showSelectedMap();
