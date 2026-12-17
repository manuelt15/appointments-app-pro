/**
 * Vida máxima de una sesión (JWT), en segundos. Es el valor por defecto de
 * Auth.js (30 días), escrito a propósito: la lista de sesiones revocadas
 * guarda cada entrada exactamente este tiempo, y si la vida de la sesión
 * cambiara sin que cambiara la caducidad de la lista, una sesión revocada
 * volvería a valer antes de caducar. Los dos valores salen de aquí.
 *
 * Sin dependencias: lo importa `auth.config.ts`, que también carga el proxy de edge.
 */
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
