'use client'

/* The framed-clip half of DKBezeler's display pair — a client component because the
 * prefers-reduced-motion check needs matchMedia. It lives in its own file so
 * dk-bezeler.tsx stays server-safe (DKBezelImage's renderImage takes a function,
 * which can't cross a client boundary); dk-bezeler.tsx re-exports it, so consumers
 * keep one import path. */

import { useEffect, useRef, useState } from 'react'

export interface DKBezelVideoProps {
  /** Base path of the baked pair: `${base}-light.mp4`, `${base}-dark.mp4` and the
   *  matching .jpg posters, exactly as dkbezeler wrote them. */
  base: string
  /** Accessible label for the clip. */
  alt?: string
  /** Intrinsic pixels of the baked videos (dkbezeler prints them). Declares the
   *  aspect ratio so the box holds its size before video metadata arrives (a bare
   *  <video> is 300x150 until then, which costs CLS). */
  width: number
  height: number
  maxWidth?: number
  className?: string
}

/**
 * H.264 has no alpha, so the bake writes a light version and a dark version with
 * corners matched to each theme's page background. Both render; CSS shows exactly one
 * (`.dark` class convention, falling back to prefers-color-scheme). The hidden one
 * is display:none, so it never fetches past metadata or plays. Under
 * prefers-reduced-motion the clip holds its poster instead of looping — controls
 * appear so it can still be played by choice.
 */
export function DKBezelVideo({ base, alt, width, height, maxWidth = 460, className }: DKBezelVideoProps) {
  // Reduced-motion visitors get the poster, not a looping clip: autoPlay drops and controls
  // appear so the video stays reachable on demand. Read in an effect so the SSR markup stays
  // stable; live-updated because the OS toggle can flip mid-visit.
  const [reducedMotion, setReducedMotion] = useState(false)
  const figureRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReducedMotion(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])

  // Playing clips don't react to the autoPlay attribute changing, so a live preference flip is
  // applied by hand. Resume only the visible theme's clip — the display:none one must keep
  // never fetching.
  useEffect(() => {
    figureRef.current?.querySelectorAll('video').forEach((video) => {
      if (reducedMotion) video.pause()
      else if (video.offsetParent !== null) video.play().catch(() => {})
    })
  }, [reducedMotion])

  return (
    <figure ref={figureRef} className={`dkbz-figure${className ? ` ${className}` : ''}`} style={{ maxWidth }}>
      {(['light', 'dark'] as const).map((theme) => (
        <video
          key={theme}
          className={`dkbz-video dkbz-${theme}`}
          src={`${base}-${theme}.mp4`}
          poster={`${base}-${theme}.jpg`}
          style={{ aspectRatio: `${width} / ${height}` }}
          autoPlay={!reducedMotion}
          controls={reducedMotion}
          muted
          loop
          playsInline
          aria-label={alt}
        />
      ))}
    </figure>
  )
}
