// Export renderer dependencies the browser page does not load from the CDN,
// plus a synchronous scheduler so the manager's rafLoop never waits a frame.
// Spliced into the ExportControl IIFE before the manager is built.
window.GeoTIFF = { writeArrayBuffer: () => new ArrayBuffer(0) };
window.pako = { deflate: a => a };
window.__foliplusExportScheduler = () => 0;
