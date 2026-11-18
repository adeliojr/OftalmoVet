export const config = {
  maxDuration: 60,
};

export default function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key, x-api-key');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const hasServerKey = !!(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  const hasDeepSeekKey = !!(process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY !== 'MY_DEEPSEEK_API_KEY');
  return res.status(200).json({
    hasServerKey,
    hasDeepSeekKey,
    defaultModel: 'gemini-3.5-flash',
  });
}
