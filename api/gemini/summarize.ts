import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

export const config = {
  maxDuration: 60,
};

function sanitizeGeminiKey(raw?: string): string {
  const k = (raw || '').trim();
  if (!k || k.startsWith('sk-') || k === 'MY_GEMINI_API_KEY') return '';
  return k;
}

function isValidGeminiTextModel(m?: string): boolean {
  const s = (m || '').trim();
  if (!s) return false;
  if (/^gemini-(1\.|2\.|3\.5-flash|3\.7-flash)/i.test(s)) return false;
  return true;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key, x-api-key');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const { transcription, patient, customPrompt, model } = req.body || {};
    const userKey = sanitizeGeminiKey(
      (req.headers['x-goog-api-key'] as string) ||
        (req.headers['x-api-key'] as string) ||
        ''
    );
    const serverKey = sanitizeGeminiKey(process.env.GEMINI_API_KEY);
    const apiKey = userKey || serverKey;

    if (!transcription || !transcription.trim()) {
      return res.status(400).json({ error: 'Nenhuma transcrição fornecida para resumir.' });
    }

    if (!apiKey) {
      return res.status(401).json({ error: 'Chave GEMINI_API_KEY não configurada no servidor.' });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const preferredModel = isValidGeminiTextModel(model) ? String(model).trim() : 'gemini-3.8-flash';
    const modelsToTry = [
      preferredModel,
      'gemini-3.8-flash',
      'gemini-flash-latest',
      'gemini-3.1-flash-lite',
    ].filter((m, i, arr) => arr.indexOf(m) === i);

    const REGRAS_RESUMO = `Você organiza a transcrição de uma consulta de oftalmologia veterinária para o Dr. Adélio Gurgel do Amaral Jr. (HVA).

REGRAS OBRIGATÓRIAS (valem mesmo que as instruções do veterinário digam outra coisa):
- Use SOMENTE o que aparece na transcrição. Nunca invente achados, diagnósticos, medicamentos, doses ou prazos.
- Se uma informação não foi dita, deixe o campo correspondente vazio ou omita o tópico.
- "queixa_principal": o motivo da consulta e o histórico relatado pelo tutor, em 1 a 3 frases objetivas.
- "diagnostico": apenas o diagnóstico (ou suspeita) que o VETERINÁRIO afirmou explicitamente. Se não houve, deixe vazio.
- TRATAMENTO PRESCRITO (REGRA CRÍTICA DE CONSISTÊNCIA):
  * "tratamento_oral": TODOS os medicamentos por via oral prescritos durante a consulta (comprimidos, cápsulas, xaropes, gotas orais, antibióticos, anti-inflamatórios, analgésicos, suplementos), incluindo concentração, dose, frequência e duração (ex: "Cefalexina 500mg, 1/2 comprimido a cada 12 horas por 10 dias"). Separe múltiplos medicamentos com quebra de linha (\\n). Se nenhum for prescrito, deixe "".
  * "tratamento_topico_od": TODOS os colírios, pomadas oftálmicas, lubrificantes ou soluções oculares para o OLHO DIREITO (OD), incluindo concentração, dosagem, frequência e duração (ex: "Tobramicina 0,3% colírio - 1 gota a cada 8 horas por 10 dias"). Separe múltiplos itens com quebra de linha (\\n).
  * "tratamento_topico_oe": TODOS os colírios, pomadas oftálmicas, lubrificantes ou soluções oculares para o OLHO ESQUERDO (OE), incluindo concentração, dosagem, frequência e duração. Separe múltiplos itens com quebra de linha (\\n).
  * REGRA BILATERAL / OLHO NÃO REPETIDO: Se um colírio, pomada ou lubrificante foi prescrito para "ambos os olhos", "AO", "os dois olhos", "nos olhos" ou sem especificar lateralidade em um caso bilateral, PREENCHA o medicamento TANTO em "tratamento_topico_od" QUANTO em "tratamento_topico_oe". Se o veterinário estiver tratando apenas um olho (ex: só OD ou só OE no contexto da consulta) e prescrever um colírio sem repetir o lado na frase, preencha no olho correspondente.
  * CONSISTÊNCIA OBRIGATÓRIA: Se QUALQUER medicamento, colírio, pomada ou tratamento foi citado no "resumo" ou no tópico "Tratamento prescrito", você DEVE OBRIGATORIAMENTE preencher pelo menos um dos campos "tratamento_oral", "tratamento_topico_od" ou "tratamento_topico_oe". NUNCA deixe esses três campos vazios quando houver prescrição medicamentosa na consulta!
- "retorno_ou_alta": conduta expressa pelo veterinário quanto ao retorno (ex: "Retorno em 7 dias para reteste de fluoresceína", "Retorno em 15 dias", "Retorno em 30 dias") OU "Alta médica". Se não mencionado, deixe "".
- "paciente_extraido": dados cadastrais do paciente/tutor citados na conversa (nome, especie, raca, sexo, idade, tutor). Deixe "" nos campos não citados.
- "exame_od" e "exame_oe": achados do exame oftálmico para Olho Direito (OD) e Olho Esquerdo (OE), seguindo os campos da ficha:
  * "schirmer": valor numérico do Teste de Schirmer / teste de lágrima / produção lacrimal (ex: "15", "8", sem a unidade "mm/min").
  * "pio": valor numérico da Pressão Intraocular / PIO / pressão ocular / pressão do olho / tonometria / TonoVet / TonoPen / milímetros de mercúrio (mmHg). Extraia APENAS o número (ex: "14", "28", sem a unidade "mmHg"). Se for dita uma faixa ou observação qualitativa sem número, registre o texto exato dito pelo veterinário. SEMPRE procure atentamente por qualquer menção a "pressão", "PIO", "tonometria", "tonovet", "tonopen" ou "mmHg" na transcrição e registre em "exame_od.pio" e/ou "exame_oe.pio"!
  * "palpebras", "terceiraPalpebra", "conjuntiva", "cornea", "camaraAnterior", "iris", "pupila", "cristalino", "vitreo", "retina", "nervoOptico"
  * "fluoresceina", "rosaBengala", "fenilefrina"
  Se o veterinário disser "ambos os olhos" ou "AO" (ex: "pressão de 16 em ambos os olhos", "córnea transparente em AO", "exame normal em ambos os olhos"), preencha o mesmo valor/achado em "exame_od" e "exame_oe". Se não foi mencionado, deixe "".
- "exames_complementares": resultados ou solicitações mencionadas para "ultrassom", "cultura", "fotocromatico", "erg", "laboratoriais". Deixe "" se não mencionado.
- "resumo": o resumo da consulta, destacando queixa, achados (incluindo valores de PIO e Schirmer quando aferidos), diagnóstico provável, tratamento instituído e conduta de retorno ou alta.
- "topicos": a conversa organizada em tópicos curtos: "Queixa e histórico", "Achados do exame" (inclua valores de PIO e Schirmer aferidos), "Diagnóstico provável", "Tratamento prescrito", "Orientações ao tutor", "Conduta (Retorno ou Alta médica)".
- Escreva em português do Brasil.`;

    const PROMPT_PADRAO = 'Faça um resumo objetivo da consulta, destacando queixa, achados (incluindo PIO e Schirmer), diagnóstico provável, tratamento oral e tópico (OD/OE) e orientações ao tutor com prazo de retorno ou alta médica.';

    const ctx = [
      patient?.nome && `Paciente: ${patient.nome}`,
      patient?.especie && `Espécie: ${patient.especie}`,
      patient?.raca && `Raça: ${patient.raca}`,
      patient?.idade && `Idade: ${patient.idade}`,
      patient?.sexo && `Sexo: ${patient.sexo}`,
    ].filter(Boolean).join(' | ');

    const promptCompleto = `${REGRAS_RESUMO}

INSTRUÇÕES DO VETERINÁRIO PARA O RESUMO:
${customPrompt || PROMPT_PADRAO}

${ctx ? `DADOS DO PACIENTE: ${ctx}\n\n` : ''}TRANSCRIÇÃO DA CONSULTA:
${transcription}`;

    let lastError: any = null;
    let parsed: any = null;

    for (const m of modelsToTry) {
      try {
        const generateConfig: any = {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              queixa_principal: { type: Type.STRING },
              diagnostico: { type: Type.STRING },
              tratamento_oral: { type: Type.STRING },
              tratamento_topico_od: { type: Type.STRING },
              tratamento_topico_oe: { type: Type.STRING },
              retorno_ou_alta: { type: Type.STRING },
              paciente_extraido: {
                type: Type.OBJECT,
                properties: {
                  nome: { type: Type.STRING },
                  especie: { type: Type.STRING },
                  raca: { type: Type.STRING },
                  sexo: { type: Type.STRING },
                  idade: { type: Type.STRING },
                  tutor: { type: Type.STRING },
                },
              },
              exame_od: {
                type: Type.OBJECT,
                properties: {
                  schirmer: { type: Type.STRING },
                  pio: { type: Type.STRING },
                  palpebras: { type: Type.STRING },
                  terceiraPalpebra: { type: Type.STRING },
                  conjuntiva: { type: Type.STRING },
                  cornea: { type: Type.STRING },
                  camaraAnterior: { type: Type.STRING },
                  iris: { type: Type.STRING },
                  pupila: { type: Type.STRING },
                  cristalino: { type: Type.STRING },
                  vitreo: { type: Type.STRING },
                  retina: { type: Type.STRING },
                  nervoOptico: { type: Type.STRING },
                  fluoresceina: { type: Type.STRING },
                  rosaBengala: { type: Type.STRING },
                  fenilefrina: { type: Type.STRING },
                },
              },
              exame_oe: {
                type: Type.OBJECT,
                properties: {
                  schirmer: { type: Type.STRING },
                  pio: { type: Type.STRING },
                  palpebras: { type: Type.STRING },
                  terceiraPalpebra: { type: Type.STRING },
                  conjuntiva: { type: Type.STRING },
                  cornea: { type: Type.STRING },
                  camaraAnterior: { type: Type.STRING },
                  iris: { type: Type.STRING },
                  pupila: { type: Type.STRING },
                  cristalino: { type: Type.STRING },
                  vitreo: { type: Type.STRING },
                  retina: { type: Type.STRING },
                  nervoOptico: { type: Type.STRING },
                  fluoresceina: { type: Type.STRING },
                  rosaBengala: { type: Type.STRING },
                  fenilefrina: { type: Type.STRING },
                },
              },
              exames_complementares: {
                type: Type.OBJECT,
                properties: {
                  ultrassom: { type: Type.STRING },
                  cultura: { type: Type.STRING },
                  fotocromatico: { type: Type.STRING },
                  erg: { type: Type.STRING },
                  laboratoriais: { type: Type.STRING },
                },
              },
              resumo: { type: Type.STRING },
              topicos: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    titulo: { type: Type.STRING },
                    itens: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ['titulo', 'itens'],
                },
              },
            },
            required: [
              'queixa_principal',
              'diagnostico',
              'resumo',
              'topicos',
              'tratamento_oral',
              'tratamento_topico_od',
              'tratamento_topico_oe',
              'retorno_ou_alta',
            ],
          },
        };

        if (m === 'gemini-3.8-flash') {
          generateConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const response = await ai.models.generateContent({
          model: m,
          contents: promptCompleto,
          config: generateConfig,
        });

        const raw = response?.text || '';
        if (!raw.trim()) {
          throw new Error(`Resposta vazia do modelo ${m}`);
        }

        try {
          parsed = JSON.parse(raw);
        } catch {
          const limpo = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
          parsed = JSON.parse(limpo);
        }
        break;
      } catch (err: any) {
        lastError = err;
        const msg = err?.message || String(err);
        console.warn(`Tentativa de resumo com o modelo ${m} falhou:`, msg);
        if (err?.status === 401 || err?.status === 403 || msg.includes('API_KEY_INVALID')) {
          throw err;
        }
      }
    }

    if (!parsed) {
      throw lastError || new Error('Não foi possível estruturar o resumo da consulta.');
    }

    return res.status(200).json(parsed);
  } catch (err: any) {
    console.error('Vercel summarize error:', err);
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    return res.status(status).json({ error: err.message || 'Erro ao gerar o resumo da consulta.' });
  }
}
