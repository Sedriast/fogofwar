const EPSILON_ANGLE = 0.0001;
const EPSILON_DENOMINATOR = 1e-8;

export class VisibilityManager {
  constructor(maxWalls = 256) {
    this.originX = 0;
    this.originY = 0;
    this.radius = 0;

    this.walls = new Float32Array(0);
    this.wallCount = 0;

    this._capacity = 0;

    this._angles = new Float32Array(0);
    this._hitX = new Float32Array(0);
    this._hitY = new Float32Array(0);
    this._order = new Uint32Array(0);

    this._polyX = new Float32Array(0);
    this._polyY = new Float32Array(0);

    this._sortStackLeft = new Int32Array(0);
    this._sortStackRight = new Int32Array(0);

    this._result = {
      x: this._polyX,
      y: this._polyY,
      count: 0,
    };

    this._ensureCapacity(maxWalls * 6);
  }

  setWalls(walls) {
    this.walls = walls || new Float32Array(0);
    this.wallCount = (this.walls.length / 4) | 0;
    this._ensureCapacity(this.wallCount * 6);
  }

  compute(originX, originY, walls, radius) {
    if (walls) {
      this.setWalls(walls);
    }

    this.originX = originX;
    this.originY = originY;
    this.radius = radius;

    const wallData = this.walls;
    const wallCount = this.wallCount;

    if (wallCount === 0 || radius <= 0) {
      this._result.count = 0;
      return this._result;
    }

    let rayCount = 0;

    for (let i = 0; i < wallCount; i += 1) {
      const baseIndex = i * 4;

      const ax = wallData[baseIndex];
      const ay = wallData[baseIndex + 1];
      const bx = wallData[baseIndex + 2];
      const by = wallData[baseIndex + 3];

      let angle = Math.atan2(ay - originY, ax - originX);
      rayCount = this._castTriplet(angle, rayCount);

      angle = Math.atan2(by - originY, bx - originX);
      rayCount = this._castTriplet(angle, rayCount);
    }

    if (rayCount === 0) {
      this._result.count = 0;
      return this._result;
    }

    this._sortByAngle(rayCount);

    for (let i = 0; i < rayCount; i += 1) {
      const idx = this._order[i];
      this._polyX[i] = this._hitX[idx];
      this._polyY[i] = this._hitY[idx];
    }

    this._result.count = rayCount;
    return this._result;
  }

  buildPath(ctx) {
    const count = this._result.count;
    if (count <= 0) {
      return false;
    }

    ctx.beginPath();
    ctx.moveTo(this._polyX[0], this._polyY[0]);

    for (let i = 1; i < count; i += 1) {
      ctx.lineTo(this._polyX[i], this._polyY[i]);
    }

    ctx.closePath();
    return true;
  }

  _castTriplet(baseAngle, rayCount) {
    rayCount = this._castSingleRay(baseAngle - EPSILON_ANGLE, rayCount);
    rayCount = this._castSingleRay(baseAngle, rayCount);
    rayCount = this._castSingleRay(baseAngle + EPSILON_ANGLE, rayCount);
    return rayCount;
  }

  _castSingleRay(angle, rayCount) {
    const ox = this.originX;
    const oy = this.originY;
    const radius = this.radius;

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    let bestT = radius;
    let bestX = ox + dirX * radius;
    let bestY = oy + dirY * radius;

    const wallData = this.walls;
    const wallCount = this.wallCount;

    for (let i = 0; i < wallCount; i += 1) {
      const baseIndex = i * 4;

      const ax = wallData[baseIndex];
      const ay = wallData[baseIndex + 1];
      const bx = wallData[baseIndex + 2];
      const by = wallData[baseIndex + 3];

      const sx = bx - ax;
      const sy = by - ay;

      const denominator = dirX * sy - dirY * sx;
      if (denominator > -EPSILON_DENOMINATOR && denominator < EPSILON_DENOMINATOR) {
        continue;
      }

      const aoX = ax - ox;
      const aoY = ay - oy;

      const t = (aoX * sy - aoY * sx) / denominator;
      if (t < 0 || t > bestT) {
        continue;
      }

      const u = (aoX * dirY - aoY * dirX) / denominator;
      if (u < 0 || u > 1) {
        continue;
      }

      bestT = t;
      bestX = ox + dirX * t;
      bestY = oy + dirY * t;
    }

    this._angles[rayCount] = angle;
    this._hitX[rayCount] = bestX;
    this._hitY[rayCount] = bestY;
    this._order[rayCount] = rayCount;

    return rayCount + 1;
  }

  _sortByAngle(count) {
    if (count <= 1) {
      return;
    }

    let top = 0;
    this._sortStackLeft[top] = 0;
    this._sortStackRight[top] = count - 1;

    while (top >= 0) {
      const left = this._sortStackLeft[top];
      const right = this._sortStackRight[top];
      top -= 1;

      let i = left;
      let j = right;
      const pivot = this._angles[this._order[(left + right) >> 1]];

      while (i <= j) {
        while (this._angles[this._order[i]] < pivot) i += 1;
        while (this._angles[this._order[j]] > pivot) j -= 1;

        if (i <= j) {
          const tmp = this._order[i];
          this._order[i] = this._order[j];
          this._order[j] = tmp;
          i += 1;
          j -= 1;
        }
      }

      if (left < j) {
        top += 1;
        this._sortStackLeft[top] = left;
        this._sortStackRight[top] = j;
      }

      if (i < right) {
        top += 1;
        this._sortStackLeft[top] = i;
        this._sortStackRight[top] = right;
      }
    }
  }

  _ensureCapacity(requiredRayCapacity) {
    if (requiredRayCapacity <= this._capacity) {
      return;
    }

    const next = Math.max(requiredRayCapacity, this._capacity === 0 ? 1024 : this._capacity * 2);
    this._capacity = next;

    this._angles = new Float32Array(next);
    this._hitX = new Float32Array(next);
    this._hitY = new Float32Array(next);
    this._order = new Uint32Array(next);

    this._polyX = new Float32Array(next);
    this._polyY = new Float32Array(next);

    // quicksort iterative stack worst-case depth O(n), allocate once.
    this._sortStackLeft = new Int32Array(next);
    this._sortStackRight = new Int32Array(next);

    this._result.x = this._polyX;
    this._result.y = this._polyY;
  }
}
