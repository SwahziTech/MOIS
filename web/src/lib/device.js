/*
 * Phone or computer layout by DEVICE, not window width (2026-12-09, the user): a touch device (phones, tablets —
 * the main pointer is a finger) gets the phone layout; a computer with a mouse keeps the computer layout however
 * narrow its window. The same test as the stylesheet's @media (pointer: coarse).
 */
export const PHONE_MQ = '(pointer: coarse)';
export const isPhoneDevice = () => window.matchMedia(PHONE_MQ).matches;
