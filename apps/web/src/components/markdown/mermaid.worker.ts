import mermaid from 'mermaid';
import type { Diagram } from './diagram';

mermaid.initialize({
  startOnLoad: false,
  theme: 'classic-dark',
  themeVariables: {
    mainBkg: '#17171a',
    nodeBorder: '#a4a3ad',
    nodeTextColor: '#f4f3ef',
    lineColor: '#ef67b1',
  },
  flowchart: { minNodeWidth: 0, rankSpacing: 26, padding: 7 },
  securityLevel: 'stricter',
  imageLabels: false,
  linkSchemes: [],
  limits: {
    maxNodes: 128,
    maxEdges: 192,
    maxDepth: 16,
    maxOutputLength: 1_000_000,
  },
});

self.addEventListener('message', async ({ data }: MessageEvent<string>) => {
  let result: Diagram | null;
  try {
    const { svg, width, height } = await mermaid.render('chat-diagram', data);
    // Why: diagram markup must never enter the
    // conversation DOM, so it is drawn as an image.
    result = {
      url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
      width,
      height,
    };
  } catch {
    result = null;
  }
  self.postMessage(result, { transfer: [] });
});
