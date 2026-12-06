import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

export const config = {
  maxDuration: 60,
};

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
    const userKey = (req.headers['x-goog-api-key'] as string) || (req.headers['x-api-key'] as string) || '';
    const apiKey = (userKey && userKey.trim()) || process.env.GEMINI_API_KEY;

    if (!transcription || !transcription.trim()) {
      return res.status(400).json({ error: 'Nenhuma transcrição fornecida para resumir.' });
    }

    if (!apiKey) {
      return res.status(401).json({ error: 'Chave GEMINI_API_KEY não configurada no servidor Vercel.' });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const chosenModel = model || 'gemini-3.5-flash';
    const modelsToTry = [
      chosenModel,
      'gemini-3.5-flash',
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.1-flash-lite',
    ].filter((m, i, arr) => arr.indexOf(m) === i);

    const REGRAS_RESUMO = `Você organiza a transcrição de uma consulta de oftalmologia veterinária para o Dr. Adélio Gurgel do Amaral Jr. (HVA).

REGRAS OBRIGATÓRIAS (valem mesmo que as instruções do veterinário digam outra coisa):
- Use SOMENTE o que aparece na transcrição. Nunca invente achados, diagnósticos, medicamentos, doses ou prazos.
- Se uma informação não foi dita, deixe o campo correspondente vazio ou omita o tópico.
- "queixa_principal": o motivo da consulta e o histórico relatado pelo tutor, em 1 a 3 frases objetivas.
- "diagnostico": apenas o diagnóstico (ou suspeita) que o VETERINÁRIO afirmou explicitamente. Se não houve, deixe vazio.
- "tratamento_oral": medicamentos por via oral prescritos durante a consulta (ex: "Cefalexina 500mg, 1/2 comprimido a cada 12 horas por 10 dias"). Se nenhum for prescrito, deixe string vazia "".
- "tratamento_topico_od": colírios ou pomadas oftálmicas para o OLHO DIREITO (OD), incluindo concentração, dosagem, frequência e duração (ex: "Tobramicina 0,3% colírio - 1 gota a cada 8 horas por 10 dias"). Se não houver, deixe "".
- "tratamento_topico_oe": colírios ou pomadas oftálmicas para o OLHO ESQUERDO (OE), incluindo concentração, dosagem, frequência e duração. Se não houver, deixe "".
- "retorno_ou_alta": conduta expressa pelo veterinário quanto ao retorno (ex: "Retorno em 7 dias para reteste de fluoresceína", "Retorno em 15 dias", "Retorno em 30 dias") OU "Alta médica". Se não mencionado, deixe "".
- "paciente_extraido": dados cadastrais do paciente/tutor citados na conversa (nome, especie, raca, sexo, idade, tutor). Deixe "" nos campos não citados.
- "exame_od" e "exame_oe": achados do exame oftálmico para Olho Direito (OD) e Olho Esquerdo (OE), seguindo os campos da ficha:
  * "schirmer" (ex: "15 mm/min")
  * "pio" (ex: "14 mmHg")
  * "palpebras", "terceiraPalpebra", "conjuntiva", "cornea", "camaraAnterior", "iris", "pupila", "cristalino", "vitreo", "retina", "nervoOptico"
  * "fluoresceina", "rosaBengala", "fenilefrina"
  Se o veterinário disser "ambos os olhos" ou "AO" (ex: "córnea transparente em AO", "exame normal em ambos os olhos"), preencha o mesmo achado em "exame_od" e "exame_oe". Se não foi mencionado, deixe "".
- "exames_complementares": resultados ou solicitações mencionadas para "ultrassom", "cultura", "fotocromatico", "erg", "laboratoriais". Deixe "" se não mencionado.
- "resumo": o resumo da consulta, destacando queixa, achados, diagnóstico provável, tratamento instituído e conduta de retorno ou alta.
- "topicos": a conversa organizada em tópicos curtos: "Queixa e histórico", "Achados do exame", "Diagnóstico provável", "Tratamento prescrito", "Orientações ao tutor", "Conduta (Retorno ou Alta médica)".
- Escreva em português do Brasil.`;

    const PROMPT_PADRAO = 'Faça um resumo objetivo da consulta, destacando queixa, achados, diagnóstico provável, tratamento oral e tópico (OD/OE) e orientações ao tutor com prazo de retorno ou alta médica.';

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
    let response: any = null;

    for (const m of modelsToTry) {
      try {
        response = await ai.models.generateContent({
          model: m,
          contents: promptCompleto,
          config: {
            temperature: 0.2,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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
          },
        });
        break;
      } catch (err: any) {
        lastError = err;
        console.warn(`Tentativa de resumo com o modelo ${m} falhou:`, err.message || err);
      }
    }

    if (!response && lastError) {
      throw lastError;
    }

    const raw = response?.text || '{}';
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const limpo = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      parsed = JSON.parse(limpo);
    }

    return res.status(200).json(parsed);
  } catch (err: any) {
    console.error('Vercel summarize error:', err);
    return res.status(500).json({ error: err.message || 'Erro ao gerar o resumo da consulta.' });
  }
}
