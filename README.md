# Route Genome

Route Genome evolves closed tours through U.S. cities. Random triplets form
each chromosome. The simulation discovers which triplets express cities, then
evolves their order through selection, crossover, and mutation.

This project ports the Java solver and reuses its map, graphs, population
cards, and replay format. The TypeScript solver runs in a dedicated browser
Web Worker. The local server serves static files.

## Run locally

Use Node.js 20 or later.

```sh
npm ci
npm run dev
```

Open [Route Genome](http://127.0.0.1:8766/), choose a map and experiment, and click
**Run live**. **Run settings** lets you enter a seed and tune the solver.
The default run uses 1,000 individuals and stops at the known optimum or
the generation limit. Classic defaults to 500 generations and a 2.0 shuffle
multiplier. Lower 48 defaults to 2,000 generations and a 0.8 shuffle multiplier.
**Open replay** accepts the same version 2 and 3
`.gats` files as the Java project, plus version 4 for the larger challenge.

During or after a live run, **Explain this improvement** opens the recorded
birth of the best tour at the selected generation. It shows the two parents,
the crossover, and any mutations, shuffle, or inversion that actually occurred.
Older replay files can still be viewed in the map and charts. Birth traces
are held in memory for the current live run.

Edit the viewer in `public/` and the solver in `src/`. Run `npm run build`
and refresh the browser to see changes. The output in `dist/` is a static
site that can be served over HTTP locally or HTTPS when hosted. Set `PORT`
to override the development server's default port.

## Lower 48 challenge

The original 20-city map is available as **Classic**. **Lower 48** uses one
real place in each contiguous state. The locations come from the
[2025 Census Bureau Places Gazetteer](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2025.html)
and were selected to spread the points across the map.

The Lower 48 distance uses great-circle legs rounded individually to the
nearest meter. The shortest tour under those rules is **18,929.490 km**.
To reproduce the certificate with SciPy installed, run
`python3 scripts/certify-states.py`. It solves for the tour and checks that
the integer distance equals the solver's lower bound.

## Verify

```sh
npm test
```

The parity tests compare seeded runs against Java fixtures for all four
experiments. They check genomes, population snapshots, and the optimum stop.
To regenerate the fixtures, run `node test/seeded-parity.test.mjs --regenerate-java-fixtures`
with JDK 17 or later and the original Java repo next to this project.

The original viewer and baseline recording came from the
[Java project at commit 1ef321d](https://github.com/ryanguill/ga-travelling-salesman/commit/1ef321d).
The map uses simplified 2017 Census state boundaries from
[U.S. Atlas](https://github.com/topojson/us-atlas).
