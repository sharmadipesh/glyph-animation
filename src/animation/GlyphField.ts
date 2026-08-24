import * as THREE from 'three'
import type { Rect } from '../composition/Composition'
import { MAX_INSTANCES } from '../config/animationConfig'
import { makeRng, hashSeed } from '../core/rng'

/**
 * The glyph lattice.
 *
 * Positions come from a jittered, row-offset grid that tiles the domain
 * *exactly* — Nx by Ny cells covering the rect with no remainder. That
 * exactness is what lets the vertex shader wrap with a single mod(): the field
 * is seamlessly infinite, so the diagonal drift never exposes an empty edge and
 * no glyph is ever recycled or teleported visibly.
 *
 * Two details keep the baseline field looking like the references rather than
 * either a rigid grid or a random scatter:
 *
 *   - alternate rows are offset by half a cell (hexagonal packing), which
 *     raises the minimum separation for a given count and breaks up the
 *     rectilinear read. Ny is forced even so the offset still wraps.
 *   - jitter is a modest fraction of the cell (~30%) and stays inside it, so
 *     the tiling remains periodic and no two glyphs can clump.
 *
 * Buffers are allocated once at the maximum quality tier; changing the count
 * rebuilds the lattice in place and moves `instanceCount`, so adaptive quality
 * never reallocates GPU memory mid-animation.
 */
export class GlyphField {
  readonly geometry: THREE.InstancedBufferGeometry
  readonly capacity: number

  private baseAttr: THREE.InstancedBufferAttribute
  private randAttr: THREE.InstancedBufferAttribute
  private targetAttr: THREE.InstancedBufferAttribute
  private formAttr: THREE.InstancedBufferAttribute
  private baseArray: Float32Array
  private randArray: Float32Array
  private targetArray: Float32Array
  private formArray: Float32Array
  private currentCount = 0

  constructor(capacity: number = MAX_INSTANCES) {
    this.capacity = capacity

    // Unit quad: the glyph is expanded and oriented entirely in the shader.
    const quad = new THREE.PlaneGeometry(1, 1)
    this.geometry = new THREE.InstancedBufferGeometry()
    this.geometry.index = quad.index
    this.geometry.setAttribute('position', quad.getAttribute('position'))
    this.geometry.setAttribute('uv', quad.getAttribute('uv'))
    quad.dispose()

    this.baseArray = new Float32Array(capacity * 2)
    this.randArray = new Float32Array(capacity * 4)
    // Macro-character target: world position, plus (formWeight, angle, scale,
    // wave). Instances that stay in the background field carry formWeight 0.
    this.targetArray = new Float32Array(capacity * 2)
    this.formArray = new Float32Array(capacity * 4)
    this.baseAttr = new THREE.InstancedBufferAttribute(this.baseArray, 2)
    this.randAttr = new THREE.InstancedBufferAttribute(this.randArray, 4)
    this.targetAttr = new THREE.InstancedBufferAttribute(this.targetArray, 2)
    this.formAttr = new THREE.InstancedBufferAttribute(this.formArray, 4)
    for (const a of [this.baseAttr, this.randAttr, this.targetAttr, this.formAttr]) {
      a.setUsage(THREE.DynamicDrawUsage)
    }
    this.geometry.setAttribute('aBase', this.baseAttr)
    this.geometry.setAttribute('aRand', this.randAttr)
    this.geometry.setAttribute('aTarget', this.targetAttr)
    this.geometry.setAttribute('aForm', this.formAttr)

    // Positions are computed in the shader, so the CPU cannot know the bounds.
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)
  }

  get count(): number {
    return this.currentCount
  }

  /** Centre-to-centre spacing of the last built lattice, world units. */
  spacing = 0

  /**
   * Rebuild the lattice for a domain and target count.
   * Returns the realised count (rounded to a whole grid).
   */
  build(domain: Rect, targetCount: number, seed: number, jitter = 0.3): number {
    const wanted = Math.min(Math.max(targetCount, 64), this.capacity)

    // Cells as square as possible so glyph spacing is isotropic.
    const aspect = domain.width / domain.height
    let nx = Math.max(2, Math.round(Math.sqrt(wanted * aspect)))
    let ny = Math.max(2, Math.round(wanted / nx))
    if (ny % 2 === 1) ny += 1 // even rows, so the half-cell offset wraps cleanly
    while (nx * ny > this.capacity) {
      if (nx >= ny) nx--
      else ny -= 2
    }

    const cw = domain.width / nx
    const ch = domain.height / ny

    const posRng = makeRng(hashSeed(seed, 1))
    const attrRng = makeRng(hashSeed(seed, 2))
    const j = Math.max(0, Math.min(jitter, 0.5))

    let i = 0
    for (let gy = 0; gy < ny; gy++) {
      const rowOffset = gy % 2 === 0 ? 0 : 0.5
      for (let gx = 0; gx < nx; gx++) {
        // Jitter stays well inside the cell: enough to break the grid read,
        // not enough to let neighbours collide.
        const jx = (posRng() - 0.5) * j
        const jy = (posRng() - 0.5) * j
        const x = domain.minX + (gx + 0.5 + rowOffset + jx) * cw
        // Wrap the offset row back into the domain so the tiling stays exact.
        this.baseArray[i * 2] =
          x >= domain.maxX ? x - domain.width : x < domain.minX ? x + domain.width : x
        this.baseArray[i * 2 + 1] = domain.minY + (gy + 0.5 + jy) * ch

        this.randArray[i * 4] = attrRng() // size
        this.randArray[i * 4 + 1] = attrRng() // brightness
        this.randArray[i * 4 + 2] = attrRng() // reserved
        this.randArray[i * 4 + 3] = attrRng() // rotation jitter
        i++
      }
    }

    this.currentCount = i
    this.spacing = Math.sqrt((domain.width * domain.height) / Math.max(i, 1))
    this.baseAttr.needsUpdate = true
    this.randAttr.needsUpdate = true
    this.baseAttr.updateRanges = [{ start: 0, count: i * 2 }]
    this.randAttr.updateRanges = [{ start: 0, count: i * 4 }]
    this.geometry.instanceCount = i

    // A rebuilt lattice invalidates every assignment; clear rather than leave
    // instances pointing at targets that belonged to different positions.
    this.clearTargets()
    return i
  }

  /** Read-only view of the base positions, for target assignment. */
  get basePositions(): Float32Array {
    return this.baseArray
  }

  clearTargets(): void {
    this.formArray.fill(0, 0, this.currentCount * 4)
    this.targetArray.fill(0, 0, this.currentCount * 2)
    this.markTargetsDirty()
  }

  /**
   * Write one instance's macro-character target.
   * `angle` is the fully-aligned stroke angle; the shader scales it by the
   * alignment uniform, so changing alignment costs nothing here.
   */
  setTarget(
    index: number,
    x: number,
    y: number,
    weight: number,
    angle: number,
    scale: number,
    wave: number,
  ): void {
    this.targetArray[index * 2] = x
    this.targetArray[index * 2 + 1] = y
    this.formArray[index * 4] = weight
    this.formArray[index * 4 + 1] = angle
    this.formArray[index * 4 + 2] = scale
    this.formArray[index * 4 + 3] = wave
  }

  markTargetsDirty(): void {
    this.targetAttr.needsUpdate = true
    this.formAttr.needsUpdate = true
    this.targetAttr.updateRanges = [{ start: 0, count: this.currentCount * 2 }]
    this.formAttr.updateRanges = [{ start: 0, count: this.currentCount * 4 }]
  }

  dispose(): void {
    this.geometry.dispose()
  }
}
