import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { ApiError } from '../../lib/errors';

const key = 'offers.ollama.selection';
async function selection() {
  const saved = await prisma.appSetting.findUnique({ where: { key } });
  return saved?.value || process.env.OFFERS_OLLAMA_MODEL?.trim();
}

// 只准从部署时已指定的服务选择本地模型，不接受网页传入的服务器地址。
export async function installedModels() {
  if (!ollamaEnabled()) return { enabled: false, models: [] as string[] };
  const model = await selection();
  try {
    const base = new URL(process.env.OFFERS_OLLAMA_URL!.trim());
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error();
    const response = await fetch(new URL('/api/tags', base), { signal: AbortSignal.timeout(6000), redirect: 'error' });
    if (!response.ok) throw new Error();
    const list = z.object({ models: z.array(z.object({ name: z.string() })) }).parse(await response.json());
    return { enabled: true, model, models: list.models.map(m => m.name).filter(n => !n.endsWith(':cloud') && !n.endsWith('-cloud')) };
  } catch {
    throw new ApiError(502, '读取本地模型失败，请检查 Ollama 服务');
  }
}

export async function chooseModel(model: string | null) {
  if (model === null) return prisma.appSetting.deleteMany({ where: { key } });
  const available = await installedModels();
  if (!available.models.includes(model)) throw new ApiError(400, '请选择已安装的模型');
  return prisma.appSetting.upsert({ where: { key }, create: { key, value: model }, update: { value: model } });
}


export function ollamaEnabled() {
  return Boolean(process.env.OFFERS_OLLAMA_URL?.trim() && process.env.OFFERS_OLLAMA_MODEL?.trim());
}

export async function askOllama(instructions: string, input: unknown, format: object, timeout: number, tokens: number) {
  if (!ollamaEnabled()) return null;
  try {
    const base = new URL(process.env.OFFERS_OLLAMA_URL!.trim());
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) return null;
    const response = await fetch(new URL('/api/chat', base), {
      method: 'POST', signal: AbortSignal.timeout(timeout), redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: await selection(), stream: false, format,
        options: { temperature: 0, num_predict: tokens },
        messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(input) }],
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const data = z.object({ message: z.object({ content: z.string().max(48_000) }) }).parse(await response.json());
    return JSON.parse(data.message.content) as unknown;
  } catch { return null; }
}
