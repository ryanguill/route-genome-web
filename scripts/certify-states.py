"""Recompute the Lower 48 optimum with SciPy's HiGHS mixed-integer solver."""

from argparse import ArgumentParser
from ast import literal_eval
from itertools import combinations
import json
import math
from pathlib import Path
import re

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import csc_matrix

ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
LOWER_48 = set("""
    AL AZ AR CA CO CT DE FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT
    NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY
""".split())
CITY_ROW = re.compile(r"""^\s*(\[["'][A-Z]{3}["']\s*,.*?\])\s*,?""")


def read_coordinates(source):
    rows = [
        literal_eval(match[1])
        for line in source.read_text().splitlines()
        if (match := CITY_ROW.match(line))
    ]
    if len(rows) != 48 or {row[2] for row in rows} != LOWER_48:
        raise ValueError("Expected exactly one city in each of the 48 contiguous states.")
    return [(math.radians(lat), math.radians(lon)) for _, _, _, lat, lon in rows]


def distance_meters(origin, destination):
    lat, lon = origin
    other_lat, other_lon = destination
    sin_lat = math.sin((other_lat - lat) / 2)
    sin_lon = math.sin((other_lon - lon) / 2)
    a = sin_lat * sin_lat + math.cos(lat) * math.cos(other_lat) * sin_lon * sin_lon
    km = 6372.797 * (2 * math.atan2(math.sqrt(a), math.sqrt(1 - a)))
    return math.floor(km * 1000 + 0.5)


def components(neighbors):
    unseen = set(range(len(neighbors)))
    while unseen:
        first = min(unseen)
        queue = [first]
        unseen.remove(first)
        component = {first}
        for vertex in queue:
            for next_vertex in neighbors[vertex]:
                if next_vertex in unseen:
                    unseen.remove(next_vertex)
                    component.add(next_vertex)
                    queue.append(next_vertex)
        yield component


def solve(coordinates):
    city_count = len(coordinates)
    all_cities = set(range(city_count))
    edges = list(combinations(range(city_count), 2))
    edge_index = {edge: k for k, edge in enumerate(edges)}
    distances = [distance_meters(coordinates[i], coordinates[j]) for i, j in edges]
    rows, columns = [], []
    for index, (left, right) in enumerate(edges):
        rows.extend((left, right))
        columns.extend((index, index))
    lower = [2] * city_count
    upper = [2] * city_count
    cuts = set()
    rounds = 0

    while True:
        rounds += 1
        matrix = csc_matrix(
            (np.ones(len(rows)), (rows, columns)), shape=(len(lower), len(edges))
        )
        result = milp(
            distances,
            integrality=np.ones(len(edges)),
            bounds=Bounds(0, 1),
            constraints=LinearConstraint(matrix, lower, upper),
            options={"mip_rel_gap": 0},
        )
        if result.status != 0 or result.x is None:
            raise RuntimeError(f"HiGHS could not prove optimality: {result.message}")

        neighbors = [[] for _ in range(city_count)]
        for (left, right), selected in zip(edges, result.x):
            if selected > 0.5:
                neighbors[left].append(right)
                neighbors[right].append(left)
        if any(len(adjacent) != 2 for adjacent in neighbors):
            raise RuntimeError("The rounded solver solution violates a degree constraint.")

        tours = list(components(neighbors))
        if len(tours) == 1:
            break

        # Each proper subset may contain at most |subset| - 1 internal edges.
        # With degree two, the smaller of a subset and its complement suffices.
        previous_count = len(cuts)
        for component in tours:
            candidate = min(sorted(component), sorted(all_cities - component), key=lambda cities: (len(cities), cities))
            key = tuple(candidate)
            if key in cuts:
                continue
            cuts.add(key)
            internal = [edge_index[edge] for edge in combinations(candidate, 2)]
            rows.extend([len(lower)] * len(internal))
            columns.extend(internal)
            lower.append(-np.inf)
            upper.append(len(candidate) - 1)
        if len(cuts) == previous_count:
            raise RuntimeError("Subtour elimination did not add a new constraint.")

    route = [0]
    previous = -1
    vertex = 0
    for _ in range(city_count - 1):
        next_vertex = min(adjacent for adjacent in neighbors[vertex] if adjacent != previous)
        route.append(next_vertex)
        previous, vertex = vertex, next_vertex
    if len(set(route)) != city_count or 0 not in neighbors[vertex]:
        raise RuntimeError("The reference route does not form a single spanning cycle.")

    meters = sum(
        distances[edge_index[tuple(sorted((left, right)))]]
        for left, right in zip(route, route[1:] + route[:1])
    )
    lower_bound = math.ceil(result.mip_dual_bound - 1e-6)
    if abs(result.fun - meters) > 1e-6 or lower_bound != meters:
        raise RuntimeError(f"The verified route ({meters}m) and the integer lower bound ({lower_bound}m) differ.")

    return {
        "kilometers": meters / 1000,
        "tour": "".join(ALPHABET[index] for index in route),
        "meters": meters,
        "integerLowerBoundMeters": lower_bound,
        "solverRounds": rounds,
        "subtourConstraints": len(cuts),
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", default=Path(__file__).resolve().parents[1] / "src/state-cities.ts")
    arguments = parser.parse_args()
    print(json.dumps(solve(read_coordinates(arguments.source)), indent=2))


if __name__ == "__main__":
    main()
