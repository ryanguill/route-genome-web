"use strict";

const birthStageNames = {
  crossover: "Crossover",
  mutation: "Mutation",
  shuffle: "Shuffle",
  inversion: "Inversion",
};
const birthKm = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const birthScore = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

class BirthInspector {
  constructor({ selectRecord, highlightCity, close }) {
    this.panel = document.getElementById("birth-inspector");
    this.viewport = document.getElementById("birth-strands");
    this.selectRecord = selectRecord;
    this.highlightCity = highlightCity;

    $("birth-previous").addEventListener("click", () => this.moveRecord(-1));
    $("birth-next").addEventListener("click", () => this.moveRecord(1));
    $("birth-close").addEventListener("click", () => {
      this.hide();
      close();
    });
    this.viewport.addEventListener("focusin", (event) => {
      if (event.target.matches(".birth-tile")) this.describeTile(event.target);
    });
    this.viewport.addEventListener("click", (event) => {
      const tile = event.target.closest(".birth-tile");
      if (tile) this.describeTile(tile);
    });
    this.viewport.addEventListener("keydown", (event) => this.moveTile(event));
  }

  hide() {
    this.panel.hidden = true;
    this.trace = undefined;
  }

  open(run, trace, reveal) {
    this.run = run;
    this.trace = trace;
    this.stage = 0;
    this.recordCount = -1;
    this.panel.hidden = false;
    this.updateNavigation(run);
    $("birth-caption").textContent = `Generation ${num.format(trace.generation)} · Individual ${num.format(trace.individual)}`;
    $("birth-stages").replaceChildren(...trace.stages.map((stage, index) => {
      const button = this.button(birthStageNames[stage.kind], () => this.showStage(index));
      button.setAttribute("aria-pressed", "false");
      return button;
    }));
    $("birth-outcome").textContent = this.outcome();
    this.showStage(0);
    if (reveal) {
      $("birth-title").focus({ preventScroll: true });
      this.panel.scrollIntoView({ block: "start" });
    }
  }

  button(label, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", callback);
    return button;
  }

  updateNavigation(run) {
    if (!this.trace || this.run !== run || this.recordCount === run.births.size) return;
    this.recordCount = run.births.size;
    this.records = [...run.births.keys()];
    const position = this.records.indexOf(this.trace.generation);
    $("birth-previous").disabled = position <= 0;
    $("birth-next").disabled = position >= this.records.length - 1;
  }

  moveRecord(direction) {
    const position = this.records.indexOf(this.trace.generation);
    const generation = this.records[position + direction];
    if (generation !== undefined) this.selectRecord(generation, false);
  }

  classify(genome) {
    const seen = new Set();
    return genome.split("-").map((gene) => {
      const city = this.run.cities.get(gene);
      if (!city) return { gene, kind: "neutral", detail: "non-city triplet" };
      const duplicate = seen.has(gene);
      seen.add(gene);
      return {
        gene, kind: duplicate ? "repeated" : "expressed",
        detail: city.name + ", " + city.state + (duplicate ? " · duplicate" : " · stop " + seen.size),
      };
    });
  }

  showStage(index) {
    const { parents, stages, crossover } = this.trace;
    const current = stages[index];
    const previous = stages[index - 1];
    const child = this.classify(current.genome);
    const previousGenes = previous?.genome.split("-");
    const changed = new Set((current.mutations || []).map(({ position }) => position));
    if (previousGenes) {
      child.forEach(({ gene }, position) => {
        if (gene !== previousGenes[position]) changed.add(position);
      });
    }

    this.stage = index;
    this.panel.dataset.stage = current.kind;
    $("birth-explanation").textContent = this.explainStage(current, previous, child, previousGenes);
    [...$("birth-stages").children].forEach((button, position) => {
      button.setAttribute("aria-pressed", String(position === index));
    });
    $("birth-gene-detail").textContent = "Focus a triplet to inspect it. Use the arrow keys to move along and between strands.";
    const strands = [
      { name: "Parent A", id: parents[0].individual, genes: this.classify(parents[0].genome), stats: parents[0].stats },
      { name: "Parent B", id: parents[1].individual, genes: this.classify(parents[1].genome), stats: parents[1].stats },
      { name: "Child", id: this.trace.individual, genes: child, stats: current.stats },
    ];
    this.renderStrands(strands, changed, index === 0);
    this.renderStats(strands);

    const jumps = [];
    if (index === 0) {
      const at = Math.min(crossover, child.length - 1);
      jumps.push(this.button("Jump to crossover", () => this.jumpTo(at, true)));
    } else if (current.mutations) {
      for (const { position, from, to } of current.mutations) {
        jumps.push(this.button(`${position + 1} · ${from} → ${to}`, () => this.jumpTo(position, true)));
      }
    } else if (changed.size) {
      jumps.push(this.button("Jump to first change", () => this.jumpTo(Math.min(...changed), true)));
    }
    $("birth-jumps").replaceChildren(...jumps);
    this.jumpTo(index === 0 ? Math.max(0, crossover - 1) : Math.min(...changed), false);
  }

  explainStage(stage, previous, child, priorGenes) {
    const cut = this.trace.crossover;
    if (stage.kind === "crossover") {
      return `The child took its first ${num.format(cut)} triplets from Parent A and the remaining ${num.format(child.length - cut)} from Parent B. Read the cyan triplets in order to see the resulting tour.`;
    }

    let text;
    if (stage.kind === "mutation") {
      const count = stage.mutations.length;
      text = `Random mutation drew ${count} replacement${count === 1 ? "" : "s"}.`;
    } else if (stage.kind === "shuffle") {
      text = "The solver reordered four sections of the chromosome.";
    } else {
      text = `A 2-opt inversion reversed part of the route and saved ${birthKm.format(stage.gainKm ?? previous.stats.km - stage.stats.km)} km.`;
    }

    const before = new Set(priorGenes.filter((gene) => this.run.cities.has(gene)));
    const after = new Set(child.filter(({ kind }) => kind === "expressed").map(({ gene }) => gene));
    const gained = [...after].filter((gene) => !before.has(gene)).map((gene) => this.run.cities.get(gene).name);
    const lost = [...before].filter((gene) => !after.has(gene)).map((gene) => this.run.cities.get(gene).name);
    if (gained.length) text += ` The tour gained ${gained.join(", ")}.`;
    if (lost.length) text += ` The tour lost ${lost.join(", ")}.`;
    if (!gained.length && !lost.length) {
      text += [...before].join("-") === [...after].join("-")
        ? " The expressed route stayed the same." : " It kept the same cities in a different order.";
    }
    return text;
  }

  renderStats(strands) {
    $("birth-stats").replaceChildren(...strands.map(({ name, id, stats }) => {
      const card = document.createElement("div");
      card.className = "birth-stat";
      const title = document.createElement("strong");
      title.textContent = `${name} #${num.format(id)}`;
      const values = document.createElement("span");
      values.textContent = `${stats.cities} / ${this.run.cities.size} cities · ${stats.cities > 1 ? birthKm.format(stats.km) + " km" : "—"} · ${stats.duplicates} duplicates`;
      const score = document.createElement("span");
      score.textContent = `Fitness ${birthScore.format(stats.fitness)}`;
      card.append(title, values, score);
      return card;
    }));
  }

  renderStrands(strands, changed, showParents) {
    const overview = document.createDocumentFragment();
    const rows = document.createDocumentFragment();
    this.tiles = strands.map(({ name, genes }, rowIndex) => {
      const miniRow = document.createElement("div");
      miniRow.className = "birth-overview-row";
      const miniTrack = document.createElement("div");
      miniTrack.className = "birth-overview-track";
      const row = document.createElement("div");
      row.className = "birth-row";
      const track = document.createElement("div");
      track.className = "birth-track";
      const isChild = rowIndex === 2;
      const tiles = genes.map(({ gene, kind, detail }, position) => {
        const didChange = isChild && changed.has(position);
        const segment = document.createElement("i");
        segment.className = "birth-segment " + kind + (didChange ? " changed" : "");
        miniTrack.append(segment);

        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "birth-tile " + kind;
        tile.textContent = gene;
        tile.tabIndex = isChild && position === 0 ? 0 : -1;
        tile.dataset.row = String(rowIndex);
        tile.dataset.position = String(position);
        tile.dataset.gene = gene;
        let description = `${name}, triplet ${position + 1}, ${gene}, ${detail}`;
        if (isChild && showParents) {
          const fromA = position < this.trace.crossover;
          tile.classList.add(fromA ? "parent-a" : "parent-b");
          if (position === this.trace.crossover) tile.classList.add("cut");
          description += `, inherited from Parent ${fromA ? "A" : "B"}`;
        }
        if (didChange) {
          tile.classList.add("changed");
          description += ", changed in this step";
        }
        tile.setAttribute("aria-label", description);
        tile.setAttribute("aria-pressed", "false");
        tile.title = description;
        track.append(tile);
        return tile;
      });
      const label = document.createElement("span");
      label.className = "birth-row-label";
      label.textContent = name;
      miniRow.append(label.cloneNode(true), miniTrack);
      row.append(label, track);
      overview.append(miniRow);
      rows.append(row);
      return tiles;
    });
    this.selectedTile = this.tiles[2][0];
    $("birth-overview").replaceChildren(overview);
    this.viewport.replaceChildren(rows);
  }

  jumpTo(position, focus) {
    const tile = this.tiles[2][Number.isFinite(position) ? position : 0];
    this.viewport.scrollLeft += tile.getBoundingClientRect().left - this.viewport.getBoundingClientRect().left -
      this.viewport.clientWidth * 0.45;
    if (focus) {
      tile.focus({ preventScroll: true });
    } else {
      this.selectedTile.tabIndex = -1;
      this.selectedTile = tile;
      tile.tabIndex = 0;
    }
  }

  moveTile(event) {
    const tile = event.target.closest(".birth-tile");
    if (!tile) return;
    const { row, position } = tile.dataset;
    const deltas = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    this.tiles[Number(row) + delta[0]]?.[Number(position) + delta[1]]?.focus();
  }

  describeTile(tile) {
    this.selectedTile.tabIndex = -1;
    this.selectedTile.setAttribute("aria-pressed", "false");
    tile.tabIndex = 0;
    tile.setAttribute("aria-pressed", "true");
    this.selectedTile = tile;
    $("birth-gene-detail").textContent = tile.title;
    this.highlightCity(this.run.cities.has(tile.dataset.gene) ? tile.dataset.gene : undefined);
  }

  outcome() {
    const previous = this.run.frames[this.trace.generation - 2];
    const result = this.trace.stages.at(-1).stats;
    if (this.run.experiment === "baseline") {
      return `A new record. The weighted fitness fell from ${birthScore.format(previous.best)} to ${birthScore.format(result.fitness)}.`;
    }
    const additionalCities = result.cities - previous.chromosome.stops.size;
    if (additionalCities > 0) {
      return `A new record. The child found ${additionalCities} more ${additionalCities === 1 ? "city" : "cities"} than the previous record holder. Coverage comes first in this experiment.`;
    }
    if (Math.round(previous.km * 1e6) > Math.round(result.km * 1e6)) {
      const difference = previous.km - result.km;
      const savings = difference < 0.001 ? "less than 0.001 km" : birthKm.format(difference) + " km";
      return `A new record. With the same city coverage, the child shortened the previous best tour by ${savings}.`;
    }
    return "A new record. The route tied on coverage and distance, and fewer duplicate city genes improved its fitness.";
  }
}
