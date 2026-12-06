import { z } from 'zod';

export const surfaceKinds = ['whiteboard', 'html_app', 'microrepo', 'boat_computer'] as const;
export type SurfaceKind = typeof surfaceKinds[number];
export const surfaceData = z.record(z.string().max(200).regex(/^[^\0]+$/), z.unknown());
export const surfaceTitle = z.string().trim().min(1).max(100).regex(/^[^\0]+$/);
const itemId = z.string().min(1).max(100).regex(/^[\w-]+$/);
const coordinate = z.number().min(-10000).max(10000);
const point = z.tuple([coordinate, coordinate]);
const color = z.enum(['gold', 'moss', 'sky', 'blossom', 'clay']);
const base = { id: itemId, color: color.optional() };
export const whiteboardItem = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('note'), x: coordinate, y: coordinate,
    title: surfaceTitle.optional(), text: z.string().trim().min(1).max(2000).regex(/^[^\0]+$/) }),
  z.strictObject({ ...base, kind: z.literal('stroke'), points: z.array(point).min(1).max(1000) }),
  z.strictObject({ ...base, kind: z.literal('box'), x: coordinate, y: coordinate,
    width: coordinate.min(0), height: coordinate.min(0) }),
]);
export type WhiteboardItem = z.infer<typeof whiteboardItem>;
export const whiteboardState = z.strictObject({ items: z.array(whiteboardItem).max(500).optional() });
export const whiteboardPatch = whiteboardState.extend({ removeIds: z.array(itemId).max(500).optional(), clear: z.boolean().optional() });

export const httpsUrl = z.url({ protocol: /^https$/ }).max(2048).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password;
}, 'Enter an HTTPS URL without embedded credentials.');
export const htmlAppState = z.strictObject({
  html: z.string().max(100000).regex(/^[^\0]*$/).optional(), state: surfaceData.optional(),
  height: z.number().int().min(80).max(900).optional(),
});
export const previewPort = z.number().int().min(1).max(65535);
const metadata = z.string().trim().min(1).max(300).regex(/^[^\0]+$/);
export const microrepoState = z.strictObject({
  url: httpsUrl.optional(), repo: metadata.optional(), branch: metadata.optional(),
  commit: metadata.optional(), port: previewPort.optional(),
});
export const computerSurfaceState = z.strictObject({ agentId: itemId.optional() });
