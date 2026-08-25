import type { ReactNode } from 'react'

/* Display components for DKBezeler's baked outputs. Both are deliberately plain:
 * the bake did the hard part, so a framed still is just an image and a framed clip
 * is just a pair of videos. No dependencies; the only client JS is the clip pair's
 * prefers-reduced-motion check, kept in dk-bezel-video.tsx so this file stays
 * server-safe (renderImage takes a function, which can't cross a client boundary). */

export { DKBezelVideo, type DKBezelVideoProps } from './dk-bezel-video'

export interface DKBezelImageProps {
  /** The baked -framed.png. */
  src: string
  alt?: string
  /** Intrinsic pixels of the baked PNG (dkbezeler prints them). Declaring them
   *  reserves layout before the file arrives. */
  width: number
  height: number
  /** Display width cap. The bake is transparent outside the device, so it sits on
   *  any background. */
  maxWidth?: number
  className?: string
  /** Render the image yourself (e.g. with next/image). */
  renderImage?: (src: string, ctx: { alt: string; className: string }) => ReactNode
}

export function DKBezelImage({ src, alt, width, height, maxWidth = 460, className, renderImage }: DKBezelImageProps) {
  return (
    <figure className={`dkbz-figure${className ? ` ${className}` : ''}`} style={{ maxWidth }}>
      {renderImage ? (
        renderImage(src, { alt: alt ?? '', className: 'dkbz-img' })
      ) : (
        <img src={src} alt={alt ?? ''} width={width} height={height} className="dkbz-img" loading="lazy" />
      )}
    </figure>
  )
}
