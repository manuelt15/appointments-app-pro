'use client'

import { useEffect, useRef } from 'react'

/**
 * El video va dentro de la ventana simulada y sin controles visibles. Arranca
 * solo (mudo, en bucle) salvo que el sistema pida movimiento reducido, en cuyo
 * caso se queda en el poster.
 */
export function StageVideo() {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    void video.play().catch(() => {})
  }, [])

  return (
    <video
      ref={videoRef}
      className="block aspect-[16/10] w-full bg-muted object-cover"
      width={1280}
      height={800}
      poster="/shift-app/poster.png"
      muted
      loop
      playsInline
      preload="metadata"
      aria-label="Recorrido por Shift App: calendario semanal del equipo, elección de la hora de un turno nuevo, creación y confirmación de turno creado."
    >
      <source src="/shift-app/shift-app-cursor.mp4" type="video/mp4" />
    </video>
  )
}
