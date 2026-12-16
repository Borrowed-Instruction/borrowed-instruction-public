/* The two drawn icons BI uses, on Reading Mode's controls, as in Justin's prototype.
   The shapes are Google's Material Symbols (Sharp, weight 200, 20px): "edit_square" and "sync",
   under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
   They are copied in as paths, so no icon font is loaded and nothing comes from another site. */

const paths = {
  write:
    'M184-184v-592h381.08l-32 32H216v528h528v-320.15l32-32V-184H184Zm296-296Zm-56 56v-87.62l366.54-366.53 89.92 83L507.77-424H424Zm407.54-369.62-39.46-41.76 39.46 41.76ZM456-456h38.69l265.62-265.62-18.85-19.84-21.38-20.39L456-497.77V-456Zm285.46-285.46-21.38-20.39 21.38 20.39 18.85 19.84-18.85-19.84Z',
  skip: 'M242.15-218.15v-32H330l-26.15-27.7q-39.62-39.23-65.73-89.73Q212-418.08 212-478.46q0-86.39 49.46-154.42 49.46-68.04 126.54-97.43v33.46q-63.77 27.62-103.88 85.97Q244-552.54 244-478.46q0 51.84 21.04 96.31 21.04 44.46 57.11 76.53l30.77 30.77v-86.07h32v142.77H242.15ZM572-229.69v-33.46q63.77-27.62 103.88-85.97Q716-407.46 716-481.54q0-51.84-21.04-96.31-21.04-44.46-57.11-76.53l-30.77-30.77v86.07h-32v-142.77h142.77v32H630l26.15 27.7q41.93 36.92 66.89 88.57Q748-541.92 748-481.54q0 86.39-49.46 154.42-49.46 68.04-126.54 97.43Z',
} as const

export type ControlIconName = keyof typeof paths

/** One of BI's drawn icons, in the colour of the text around it. Its button carries the name. */
export function ControlIcon({ name, className }: { name: ControlIconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 -960 960 960" aria-hidden="true" focusable="false">
      <path d={paths[name]} fill="currentColor" />
    </svg>
  )
}
