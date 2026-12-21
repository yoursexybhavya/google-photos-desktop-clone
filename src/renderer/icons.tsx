import React from 'react';

export type IconName =
  | 'photos'
  | 'explore'
  | 'places'
  | 'people'
  | 'albums'
  | 'utilities'
  | 'drives'
  | 'search'
  | 'sun'
  | 'moon'
  | 'pulse'
  | 'plus'
  | 'heart'
  | 'archive'
  | 'trash'
  | 'x'
  | 'check'
  | 'chevronLeft'
  | 'chevronRight'
  | 'chevronDown'
  | 'info'
  | 'star'
  | 'live'
  | 'refresh'
  | 'folder'
  | 'usb'
  | 'grid'
  | 'sparkles'
  | 'sliders'
  | 'scan'
  | 'pet'
  | 'pin'
  | 'map'
  | 'list'
  | 'globe'
  | 'cloud'
  | 'download'
  | 'lock'
  | 'camera'
  | 'layers'
  | 'stack'
  | 'video'
  | 'play'
  | 'settings'
  | 'send'
  | 'copy'
  | 'squareGrid'
  | 'aspectGrid'
  | 'filter'
  | 'folderOpen'
  | 'bug'
  | 'shield'
  | 'coffee'
  /* — Apple Photos shell — */
  | 'sidebarToggle'
  | 'photoStack'
  | 'collections'
  | 'sharedAlbums'
  | 'portrait'
  | 'viewfinder'
  | 'rawMark'
  | 'cameraViewfinder'
  | 'pen'
  | 'penSparkle'
  | 'saveBox'
  | 'eye'
  | 'doc'
  | 'importBox'
  | 'minus'
  | 'aspectRect'
  | 'filterLines'
  | 'ellipsis'
  | 'share'
  | 'rotateCw'
  | 'wand'
  | 'compare'
  /* — Dark Studio editor — */
  | 'colorWheel'
  | 'halfCircle'
  | 'eyeSlash'
  | 'dropper'
  | 'curveBox'
  | 'levelsBox'
  | 'definition'
  | 'selectiveColor'
  | 'waveform'
  | 'triangleBlade'
  | 'vignetteCircle'
  | 'flipH'
  | 'flipV'
  | 'straightenIcon'
  | 'tiltV'
  | 'tiltH'
  | 'cropMarks'
  | 'chevronsUpDown'
  | 'raw'
  | 'edit';

const PATHS: Record<IconName, React.ReactNode> = {
  photos: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.6" />
      <rect x="14" y="3" width="7" height="7" rx="1.6" />
      <rect x="3" y="14" width="7" height="7" rx="1.6" />
      <circle cx="17.5" cy="17.5" r="3.5" />
    </>
  ),
  explore: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5 13 13l-4.5 2.5L11 11z" />
    </>
  ),
  places: (
    <>
      <path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.6" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.2a3 3 0 0 1 0 5.6" />
      <path d="M17.5 14.5a5.5 5.5 0 0 1 3 5.5" />
    </>
  ),
  albums: (
    <>
      <rect x="3" y="4" width="13" height="16" rx="2" />
      <path d="M16 8h4v11a1 1 0 0 1-1 1h-3z" />
    </>
  ),
  utilities: (
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  ),
  drives: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <circle cx="8" cy="10.5" r="1.6" />
      <path d="M3 18h18" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.2-3.2" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19" />
    </>
  ),
  moon: <path d="M20 13.5A8 8 0 1 1 10.5 4 6.5 6.5 0 0 0 20 13.5z" />,
  pulse: (
    <>
      <path d="M3 12h4l2.5-7 5 14 2.5-7H21" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  heart: (
    <path d="M12 20s-7-4.5-9.2-9C1.3 8 2.6 4.8 5.8 4.8c2 0 3.2 1.3 4.2 2.6 1-1.3 2.2-2.6 4.2-2.6 3.2 0 4.5 3.2 3 6.2C19 15.5 12 20 12 20z" />
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="M5 12.5 10 17 19 7" />,
  chevronLeft: <path d="M15 5l-7 7 7 7" />,
  chevronRight: <path d="M9 5l7 7-7 7" />,
  chevronDown: <path d="M5 9l7 7 7-7" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  star: (
    <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 17l-5.2 2.6 1-5.8-4.3-4.1 5.9-.9z" />
  ),
  live: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3.2" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14-4.5L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14 4.5L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  folder: (
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  ),
  usb: (
    <>
      <rect x="7" y="3" width="10" height="6" rx="1.5" />
      <path d="M11 9v5a2 2 0 0 1-2 2H7v3M13 9v5a2 2 0 0 0 2 2h2v3" />
    </>
  ),
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.4" />
      <rect x="14" y="3" width="7" height="7" rx="1.4" />
      <rect x="3" y="14" width="7" height="7" rx="1.4" />
      <rect x="14" y="14" width="7" height="7" rx="1.4" />
    </>
  ),
  sparkles: (
    <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6zM18 14l.9 2.1L21 17l-2.1.9L18 20l-.9-2.1L15 17l2.1-.9z" />
  ),
  sliders: (
    <>
      <path d="M4 8h10M18 8h2M4 16h2M10 16h10" />
      <circle cx="16" cy="8" r="2" />
      <circle cx="8" cy="16" r="2" />
    </>
  ),
  scan: (
    <>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  pet: (
    <>
      <ellipse cx="12" cy="14" rx="5" ry="4" />
      <circle cx="7" cy="8" r="1.6" />
      <circle cx="17" cy="8" r="1.6" />
      <circle cx="9.5" cy="6.5" r="1.6" />
      <circle cx="14.5" cy="6.5" r="1.6" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.4" />
    </>
  ),
  map: (
    <>
      <path d="M9 4 4 6.2V20l5-2.2 6 2.2 5-2.2V6l-5 2.2z" />
      <path d="M9 4v13.8M15 6.2V20" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h12M8 12h12M8 18h12" />
      <circle cx="4" cy="6" r="1.2" />
      <circle cx="4" cy="12" r="1.2" />
      <circle cx="4" cy="18" r="1.2" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 2.5 15.5 0 18M12 3c-2.5 2.5-2.5 15.5 0 18" />
    </>
  ),
  cloud: (
    <path d="M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.6-1.5A4 4 0 0 1 17 18z" />
  ),
  download: (
    <>
      <path d="M12 3v12M7 10l5 5 5-5" />
      <path d="M4 21h16" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  camera: (
    <>
      <path d="M3 8a2 2 0 0 1 2-2h2l1.5-2h7L19 6h0a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <circle cx="12" cy="12.5" r="3.2" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3 3 8l9 5 9-5z" />
      <path d="M3 13l9 5 9-5M3 18l9 5 9-5" />
    </>
  ),
  stack: (
    <>
      <rect x="4" y="4" width="13" height="13" rx="2" />
      <path d="M8 20h10a2 2 0 0 0 2-2V8" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="M16 10l5-3v10l-5-3z" />
    </>
  ),
  play: <path d="M7 5l12 7-12 7z" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
    </>
  ),
  send: <path d="M4 12 20 4l-6 16-3-7z" />,
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  squareGrid: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="8" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
      <rect x="13" y="13" width="8" height="8" rx="1.5" />
    </>
  ),
  aspectGrid: (
    <>
      <rect x="3" y="4" width="10" height="7" rx="1.5" />
      <rect x="15" y="4" width="6" height="7" rx="1.5" />
      <rect x="3" y="13" width="6" height="7" rx="1.5" />
      <rect x="11" y="13" width="10" height="7" rx="1.5" />
    </>
  ),
  filter: (
    <path d="M3 5h18l-7 8v5l-4 2v-7z" />
  ),
  folderOpen: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z" />
      <path d="M3 10h18l-1.5 7.5a2 2 0 0 1-2 1.5H6.5a2 2 0 0 1-2-1.5z" />
    </>
  ),
  bug: (
    <>
      <path d="M8 7a4 4 0 0 1 8 0v1H8z" />
      <rect x="6.5" y="8" width="11" height="11" rx="5.5" />
      <path d="M6.5 12H3M21 12h-3.5M7 9l-3-2M17 9l3-2M7 16l-3 2M17 16l3 2M12 8v11" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 4 6.5v5.2c0 4.6 3.4 8.7 8 9.8 4.6-1.1 8-5.2 8-9.8V6.5z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  coffee: (
    <>
      <path d="M17 8h1a3 3 0 1 1 0 6h-1" />
      <path d="M4 8h13v7a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z" />
      <path d="M8 2v2M12 2v2" />
    </>
  ),

  /* ----------------------- Apple Photos shell icons ----------------------- */
  sidebarToggle: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9.5 4v16" />
      <path d="M5.8 8.2h1.4M5.8 11h1.4" />
    </>
  ),
  photoStack: (
    <>
      <rect x="7" y="3.5" width="14" height="11" rx="2.2" />
      <path d="M4 7.5v10a2.5 2.5 0 0 0 2.5 2.5H16" />
      <circle cx="11.2" cy="8" r="1.6" />
      <path d="M8 13.2l3-2.7 2.4 2.2 2.6-2.4 3.4 3.2" />
    </>
  ),
  collections: (
    <>
      <rect x="3" y="6" width="13" height="14" rx="2.4" />
      <path d="M8 3.5h9.6A2.4 2.4 0 0 1 20 5.9V16" />
    </>
  ),
  sharedAlbums: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.6" />
      <circle cx="9" cy="10.4" r="2.1" />
      <path d="M5.6 16.4a3.7 3.7 0 0 1 6.8 0" />
      <path d="M15.4 9.6h3.2M15.4 13h3.2" />
    </>
  ),
  portrait: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="3.4" />
      <circle cx="12" cy="9.6" r="2.9" />
      <path d="M6.8 18.4a5.6 5.6 0 0 1 10.4 0" />
    </>
  ),
  viewfinder: (
    <>
      <path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" />
      <circle cx="12" cy="12" r="3.4" />
    </>
  ),
  rawMark: (
    <>
      <path d="M7.5 19V5h5.2a4 4 0 0 1 0 8H7.5" />
      <path d="M12.4 13l4.6 6" />
    </>
  ),
  cameraViewfinder: (
    <>
      <path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" />
      <path d="M8 9.5h2l1-1.5h2l1 1.5h2a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 17 16.5H8A1.5 1.5 0 0 1 6.5 15v-4A1.5 1.5 0 0 1 8 9.5z" />
      <circle cx="12" cy="13" r="2" />
    </>
  ),
  pen: (
    <>
      <path d="M13.6 4.6l5.8 5.8L8.8 21H3v-5.8z" />
      <path d="M11.6 6.6l5.8 5.8" />
    </>
  ),
  penSparkle: (
    <>
      <path d="M12.4 4.2l5 5L7.6 19H3v-4.6z" />
      <path d="M10.6 6l5 5" />
      <path d="M18.6 13.6l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" />
    </>
  ),
  saveBox: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="2.6" />
      <path d="M12 8v6.4M9.2 11.8L12 14.6l2.8-2.8" />
    </>
  ),
  eye: (
    <>
      <path d="M2.6 12S6.4 5.8 12 5.8 21.4 12 21.4 12 17.6 18.2 12 18.2 2.6 12 2.6 12z" />
      <circle cx="12" cy="12" r="3.1" />
    </>
  ),
  eyeSlash: (
    <>
      <path d="M4.2 8.4C3 9.9 2.6 12 2.6 12s3.8 6.2 9.4 6.2c1.6 0 3-.5 4.2-1.1" />
      <path d="M9.4 6.2c.8-.2 1.7-.4 2.6-.4 5.6 0 9.4 6.2 9.4 6.2s-1 1.7-2.7 3.2" />
      <path d="M10 10a2.8 2.8 0 0 0 4 4" />
      <path d="M4 4l16 16" />
    </>
  ),
  doc: (
    <>
      <path d="M6 3.5h7.5L19 9v11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20.5v-15A1.5 1.5 0 0 1 6.5 4" />
      <path d="M13.5 3.5V9H19" />
      <path d="M8.5 13h7M8.5 16.5h5" />
    </>
  ),
  importBox: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="2.6" />
      <path d="M12 15.6V9.2M9.2 12L12 9.2 14.8 12" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  aspectRect: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2.2" />
      <path d="M8 3.6L6 6l2 2.4M16 20.4l2-2.4-2-2.4" />
      <path d="M6 6h4M18 18h-4" />
    </>
  ),
  filterLines: (
    <>
      <path d="M4 7h16M4 12h16M4 17h16" />
      <circle cx="9" cy="7" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="2.1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="17" r="2.1" fill="currentColor" stroke="none" />
    </>
  ),
  ellipsis: (
    <>
      <circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  share: (
    <>
      <path d="M12 3.5v11" />
      <path d="M8.4 6.9L12 3.3l3.6 3.6" />
      <path d="M7 10.5H5.8A1.8 1.8 0 0 0 4 12.3v6.4A1.8 1.8 0 0 0 5.8 20.5h12.4a1.8 1.8 0 0 0 1.8-1.8v-6.4a1.8 1.8 0 0 0-1.8-1.8H17" />
    </>
  ),
  rotateCw: (
    <>
      <path d="M20 11.5a8 8 0 1 0-2.2 6" />
      <path d="M20 5.5v6h-6" />
    </>
  ),
  wand: (
    <>
      <path d="M4.5 19.5l9.4-9.4" />
      <path d="M15.4 4.2l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
      <path d="M19.6 13.4l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" />
      <path d="M7.4 3.6l.5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z" />
    </>
  ),
  compare: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <rect x="7.6" y="7.6" width="8.8" height="8.8" rx="2" />
      <path d="M12 7.6v8.8" />
      <path d="M7.6 12h4.4" />
    </>
  ),

  /* --------------------- Dark Studio editor icons ------------------------ */
  colorWheel: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 3.4v8.6l7.4 4.3M12 12L4.6 16.3M12 12l7.4-4.3" />
    </>
  ),
  halfCircle: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 3.4a8.6 8.6 0 0 1 0 17.2z" fill="currentColor" stroke="none" />
    </>
  ),
  dropper: (
    <>
      <path d="M14.8 3.8a2.4 2.4 0 0 1 3.4 3.4l-2 2 1 1-1.6 1.6-4.6-4.6L12.6 5.6l1 1z" />
      <path d="M11.4 8.4L4.6 15.2V19h3.8l6.8-6.8" />
    </>
  ),
  curveBox: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="M6.5 17.5c3.4 0 4.4-10.6 11-10.6" />
      <circle cx="6.5" cy="17.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="6.9" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  levelsBox: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
      <path d="M7.5 16.5v-5M12 16.5v-9M16.5 16.5v-3" />
    </>
  ),
  definition: (
    <>
      <path d="M3.5 19.5h17L12 4.5z" />
      <path d="M7.6 14.6h8.8" />
    </>
  ),
  selectiveColor: (
    <>
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="12" cy="4.4" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18.6" cy="8.2" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18.6" cy="15.8" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19.6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="5.4" cy="15.8" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="5.4" cy="8.2" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  waveform: (
    <>
      <path d="M3 12h2.6l2-6 3 13 2.6-9 2 5.4H21" />
    </>
  ),
  triangleBlade: (
    <>
      <path d="M12 4.5L21 19.5H3z" />
      <path d="M8.4 14.4h7.2" />
    </>
  ),
  vignetteCircle: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M5.2 5.2l3.4 3.4M18.8 5.2l-3.4 3.4M5.2 18.8l3.4-3.4M18.8 18.8l-3.4-3.4" />
    </>
  ),
  flipH: (
    <>
      <path d="M12 3.5v17" strokeDasharray="2.4 2.6" />
      <path d="M10 7.5L4 12l6 4.5z" />
      <path d="M14 7.5L20 12l-6 4.5z" fill="currentColor" stroke="none" />
    </>
  ),
  flipV: (
    <>
      <path d="M3.5 12h17" strokeDasharray="2.4 2.6" />
      <path d="M7.5 10L12 4l4.5 6z" />
      <path d="M7.5 14L12 20l4.5-6z" fill="currentColor" stroke="none" />
    </>
  ),
  straightenIcon: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M6.6 15.4L15.4 6.6" />
      <path d="M9.4 17.4l-2 2M16.6 6.6l2-2" />
    </>
  ),
  tiltV: (
    <>
      <path d="M8.4 4.5h7.2L19 19.5H5z" />
      <path d="M12 8v8M9.6 13.6L12 16l2.4-2.4" />
    </>
  ),
  tiltH: (
    <>
      <path d="M4.5 8.4v7.2L19 19V5z" />
      <path d="M8 12h8M13.6 9.6L16 12l-2.4 2.4" />
    </>
  ),
  cropMarks: (
    <>
      <path d="M6.5 2.5v15h15" />
      <path d="M2.5 6.5h15v15" />
    </>
  ),
  chevronsUpDown: (
    <>
      <path d="M8.5 10L12 6.5 15.5 10" />
      <path d="M8.5 14L12 17.5 15.5 14" />
    </>
  ),
  raw: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M6.5 14.5v-5h2.2a1.4 1.4 0 0 1 0 2.8H6.5m2.3 0 1.4 2.2" />
      <path d="M12.5 14.5 14 9.5l1.5 5m-2.4-1.6h1.8" />
    </>
  ),
  edit: (
    <>
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="20" y2="18" />
      <circle cx="9" cy="6" r="2" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="2" fill="currentColor" stroke="none" />
      <circle cx="10" cy="18" r="2" fill="currentColor" stroke="none" />
    </>
  ),
};

export function Icon({
  name,
  size = 20,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
