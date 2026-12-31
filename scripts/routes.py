"""Walking and driving distances along OpenStreetMap's streets and paths.

build_data.py uses this. Everything is in metres on its flat local plane.
"""
import heapq
import json
import math
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict

SERVER = "https://overpass-api.de/api/interpreter"
# Streets a car can use. Walkers can use these too, except the ones in NO_WALKING.
ROADS = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
         "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential",
         "living_street", "service"}
NO_WALKING = {"motorway", "motorway_link", "trunk", "trunk_link"}
PATHS = {"footway", "path", "cycleway", "pedestrian", "steps", "track", "bridleway"}
# Homes do not front onto these, so a route only starts here if there is nothing else.
NOT_A_FRONT = PATHS | NO_WALKING | {"service"}
# Long stretches are cut into pieces this long, so that a route can start or end part way along.
PIECE = 20
# How far apart two things can be and still count as being at the same spot. It is about the width
# of a street, so that walkers can cross the one they are on.
REACH = 15
# How much grass someone will cross from the kerb. Less than the depth of a lot, so that nobody walks
# through a house to the park behind it.
VERGE = 30
# A street with the right name further away than this is a different part of town.
SAME_STREET = 200
CELL = 100


def download(box):
    """Download every street and path in a box.

    :param box: (west, south, east, north) in degrees.
    :return: list of OpenStreetMap ways and nodes. Tries three times, as the free server is often busy.
    """
    w, s, e, n = box
    query = f'[out:json][timeout:90];way["highway"]({s},{w},{n},{e});out body;>;out skel qt;'
    request = urllib.request.Request(SERVER, urllib.parse.urlencode({"data": query}).encode(),
                                     {"User-Agent": "neighbourhood-map-builder/1.0"})
    for wait in (10, 30, None):
        try:
            with urllib.request.urlopen(request, timeout=120) as r:
                return json.load(r)["elements"]
        except urllib.error.URLError:
            if wait is None:
                raise
            time.sleep(wait)


class Network:
    """The streets and paths that one way of travelling can use, as points joined by links.

    `points` holds each point's (x, y). `links` runs backwards, from a point to the points that
    lead to it, because `search` works outwards from the amenities.

    :param rows: what `download` returned.
    :param plane: the Plane used to convert to metres.
    :param mode: "walk" or "drive".
    """

    def __init__(self, rows, plane, mode):
        self.points, self.links = [], defaultdict(list)
        self.streets = defaultdict(set)  # street name: its points
        self.fronts = set()              # points on any street that homes face
        where = {r["id"]: plane.xy((r["lon"], r["lat"])) for r in rows if r["type"] == "node"}
        ids = {}

        def point(node):
            """Give an OpenStreetMap node its place in `points`.

            :param node: the node's OpenStreetMap id.
            :return: its position in `points`.
            """
            if node not in ids:
                ids[node] = self.add(where[node])
            return ids[node]

        for way in rows:
            if way["type"] != "way" or not usable(way["tags"], mode):
                continue
            tags = way["tags"]
            forward, back = directions(tags) if mode == "drive" else (True, True)
            nodes = [point(n) for n in way["nodes"] if n in where]
            line = nodes[:1]
            for a, b in zip(nodes, nodes[1:]):
                line += self.between(a, b) + [b]
            for a, b in zip(line, line[1:]):
                length = math.dist(self.points[a], self.points[b])
                if forward:
                    self.links[b].append((a, length))
                if back:
                    self.links[a].append((b, length))
            if tags["highway"] not in NOT_A_FRONT:
                self.fronts.update(line)
                self.streets[tags.get("name", "").lower()].update(line)
        self.keep_main_part()

    def add(self, xy):
        """Add a point.

        :param xy: (x, y) in metres.
        :return: its position in `points`.
        """
        self.points.append(xy)
        return len(self.points) - 1

    def between(self, a, b):
        """Add evenly spaced points between two others, so that no piece is longer than PIECE.

        :param a: position of the first point.
        :param b: position of the last point.
        :return: positions of the new points, in order. Empty if the two are already close.
        """
        (ax, ay), (bx, by) = self.points[a], self.points[b]
        pieces = math.ceil(math.dist((ax, ay), (bx, by)) / PIECE)
        return [self.add((ax + (bx - ax) * i / pieces, ay + (by - ay) * i / pieces))
                for i in range(1, pieces)]

    def keep_main_part(self):
        """Forget scraps that join nothing else, then sort the rest into squares for `near`."""
        joined = defaultdict(set)
        for b, links in self.links.items():
            for a, _ in links:
                joined[a].add(b)
                joined[b].add(a)
        left, main = set(joined), set()
        while len(left) > len(main):
            part = {left.pop()}
            edge = list(part)
            while edge:
                new = joined[edge.pop()] - part
                part |= new
                edge += new
            left -= part
            main = max(main, part, key=len)
        self.fronts &= main
        self.streets = {name: found for name, points in self.streets.items() if (found := points & main)}
        self.cells = defaultdict(list)
        for i in main:
            x, y = self.points[i]
            self.cells[x // CELL, y // CELL].append(i)

    def near(self, box, margin):
        """List the points in and around a box.

        :param box: (left, bottom, right, top) in metres.
        :param margin: metres to look beyond each side.
        :return: positions of points. Some may be a little further away than `margin`.
        """
        x0, y0, x1, y1 = (int((v + m) // CELL) for v, m in zip(box, (-margin, -margin, margin, margin)))
        return [i for x in range(x0, x1 + 1) for y in range(y0, y1 + 1) for i in self.cells.get((x, y), ())]

    def doors(self, shape):
        """Find where someone can step from the network into a place, such as a park.

        :param shape: a Shape.
        :return: list of (position of a point, metres from it to the place). These are the points within
            REACH of the place and the street points within VERGE of it, or else around whichever
            of each is closest. Empty if there is nothing within 500 m.
        """
        for margin in (VERGE, 100, 500):
            gaps = [(i, shape.distance(*self.points[i])) for i in self.near(shape.box, margin)]
            streets = [(i, gap) for i, gap in gaps if i in self.fronts and gap <= margin]
            if streets or margin == 500:
                break
        found = []
        for group, enough in ((gaps, REACH), (streets, VERGE)):
            closest = min((gap for _, gap in group), default=math.inf)
            limit = enough if closest <= enough else closest + REACH
            found += [(i, gap) for i, gap in group if gap <= limit]
        return found

    def front(self, xy, address):
        """Find where a home meets its street.

        It uses the street in the address, so that a home backing onto another street, or a path behind
        its fence, does not start from there.

        :param xy: (x, y) of the home in metres.
        :param address: such as "20411 48 Avenue NW".
        :return: list of (position of a point, metres from the home), covering both sides of the street.
        """
        def closest(points):
            """Pick the point closest to the home.

            :param points: positions of points.
            :return: one of them, or None if there are none.
            """
            return min(points, key=lambda i: math.dist(xy, self.points[i]), default=None)

        start = closest(self.streets.get(address.partition(" ")[2].lower(), ()))
        if start is None or math.dist(xy, self.points[start]) > SAME_STREET:
            start = closest(self.fronts)
        if start is None:
            return []
        x, y = middle = self.points[start]
        return [(i, math.dist(xy, self.points[i])) for i in self.near((x, y, x, y), REACH)
                if math.dist(middle, self.points[i]) <= REACH]

    def search(self, places, wanted):
        """Measure the shortest route from each wanted point to the closest place.

        This is Dijkstra's algorithm, spreading out from all the places at once.

        :param places: list of Shapes to reach.
        :param wanted: positions of the points to measure from. The search stops once it has them all.
        :return: {position: (metres, position in `places` of the one it reaches)}.
        """
        queue = [(gap, n, i) for n, shape in enumerate(places) for i, gap in self.doors(shape)]
        heapq.heapify(queue)
        done, left = {}, set(wanted)
        while queue and left:
            length, n, i = heapq.heappop(queue)
            if i in done:
                continue
            done[i] = length, n
            left.discard(i)
            for j, more in self.links[i]:
                if j not in done:
                    heapq.heappush(queue, (length + more, n, j))
        return done


def usable(tags, mode):
    """Whether walkers or drivers can use a street or path.

    :param tags: the way's OpenStreetMap tags.
    :param mode: "walk" or "drive".
    :return: True or False.
    """
    kind = tags.get("highway")
    if mode == "drive":
        return kind in ROADS and tags.get("motor_vehicle", tags.get("access")) != "no"
    return (kind in PATHS | ROADS - NO_WALKING
            and tags.get("foot", tags.get("access")) not in ("no", "private")
            or kind in ROADS and tags.get("foot") in ("yes", "designated"))


def directions(tags):
    """Which ways cars can drive along a street.

    :param tags: the way's OpenStreetMap tags.
    :return: (True if forwards is allowed, True if backwards is allowed).
    """
    one_way = tags.get("oneway")
    if one_way == "-1":
        return False, True
    round_only = tags.get("junction") in ("roundabout", "circular") or tags["highway"] == "motorway"
    return True, not (one_way == "yes" or round_only and one_way != "no")


def measure(homes, places, walk, drive):
    """Find each home's nearest place on foot, and how far that same place is on foot and by car.

    :param homes: list of ((x, y), address).
    :param places: list of Shapes, all of one type, such as every park.
    :param walk: the walking Network.
    :param drive: the driving Network.
    :return: list in the same order as `homes` of (metres on foot, metres by car, Shape). Anything
        that cannot be reached is None.
    """
    def best(starts, found):
        """Pick the shortest way out of a home.

        :param starts: what `front` returned.
        :param found: what `search` returned.
        :return: (metres, position in the list that was searched), or None.
        """
        return min(((gap + found[i][0], found[i][1]) for i, gap in starts if i in found), default=None)

    fronts = [walk.front(*home) for home in homes]
    found = walk.search(places, {i for front in fronts for i, _ in front})
    on_foot = [best(front, found) for front in fronts]

    # Drive to the place the walk leads to, so that both distances are about the same one.
    visitors = defaultdict(list)
    for h, route in enumerate(on_foot):
        if route:
            visitors[route[1]].append(h)
    by_car = {}
    for n, group in visitors.items():
        starts = {h: drive.front(*homes[h]) for h in group}
        found = drive.search([places[n]], {i for start in starts.values() for i, _ in start})
        for h, start in starts.items():
            route = best(start, found)
            by_car[h] = route and route[0]
    return [(route[0], by_car[h], places[route[1]]) if route else (None, None, None)
            for h, route in enumerate(on_foot)]
