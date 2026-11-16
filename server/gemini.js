import dns from 'dns/promises';

const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';

function getEnvConfig() {
  let apiKey = (process.env.NVIDIA_API_KEY || '').trim();
  // Strip accidental "nvidia/" prefix if mistakenly prepended to key
  if (apiKey.startsWith('nvidia/')) {
    apiKey = apiKey.replace(/^nvidia\//, '');
  }

  let modelName = (process.env.NVIDIA_MODEL || 'meta/llama-3.1-70b-instruct').trim();
  // Auto-prefix "nvidia/" if model is a known nvidia model missing its namespace
  if (modelName.startsWith('nemotron-') || modelName.startsWith('cosmos-') || modelName.startsWith('nv-')) {
    modelName = `nvidia/${modelName}`;
  }

  return { apiKey, modelName };
}

/**
 * Checks whether an IP address is in a private, loopback, or link-local range.
 */
function isPrivateIp(ip) {
  if (ip === '127.0.0.1' || ip === '0.0.0.0' || ip === '::1') return true;
  const parts = ip.split('.').map(Number);
  if (parts.length === 4) {
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')) return true;
  return false;
}

/**
 * Safely fetches public HTTP/HTTPS content, preventing SSRF attacks.
 */
export async function safeFetchUrl(rawUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS protocols are allowed');
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
    throw new Error('Access to local network hosts is prohibited');
  }

  try {
    const addresses = await dns.lookup(hostname, { all: true });
    for (const addr of addresses) {
      if (isPrivateIp(addr.address)) {
        throw new Error(`Access to private IP range (${addr.address}) is forbidden`);
      }
    }
  } catch (err) {
    throw new Error(`DNS resolution failed for ${hostname}: ${err.message}`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 7000);

  try {
    const response = await fetch(parsedUrl.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SaarthiFlow-Agent/1.0'
      },
      redirect: 'follow'
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}: ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text') && !contentType.includes('json') && !contentType.includes('xml')) {
      throw new Error('Only text, HTML, or JSON content is supported');
    }

    const text = await response.text();
    const truncated = text.slice(0, 400000);

    const cleanText = truncated
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return cleanText.slice(0, 8000);
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error('Request timed out while fetching URL');
    }
    throw err;
  }
}

/**
 * Robustly parses and extracts JSON from AI model response text.
 */
function extractJson(raw) {
  if (typeof raw !== 'string') return raw;
  const str = raw.trim();

  // Try direct parse first
  try {
    return JSON.parse(str);
  } catch {
    // Proceed to extraction patterns
  }

  // 1. Markdown code block ```json ... ``` or ``` ... ```
  const codeBlockMatch = str.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch {
      // Continue to next heuristic
    }
  }

  // 2. Outermost JSON object substring {...}
  const start = str.indexOf('{');
  const end = str.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(str.slice(start, end + 1).trim());
    } catch {
      // Fall through
    }
  }

  return JSON.parse(str);
}

function validateAndNormalizePlan(rawJson, existingTasks = []) {
  let parsed;
  try {
    parsed = extractJson(rawJson);
  } catch (err) {
    throw new Error(`Invalid JSON returned by AI model: ${err.message}`);
  }

  const summary = String(parsed?.summary || 'Proposed action plan based on your request.').trim();
  const rawTasks = Array.isArray(parsed?.tasks)
    ? parsed.tasks
    : (Array.isArray(parsed?.actions) ? parsed.actions : []);

  if (rawTasks.length === 0) {
    throw new Error('AI returned an empty plan with no actionable tasks.');
  }

  const allowedPriorities = ['High', 'Medium', 'Low'];
  const allowedActions = ['create_task', 'update_task', 'complete_task', 'reschedule_task', 'delete_task'];

  const validTasks = [];

  for (const item of rawTasks) {
    const title = String(item.title || item.name || '').trim();
    if (!title) continue;

    let priority = item.priority;
    if (!allowedPriorities.includes(priority)) {
      priority = 'Medium';
    }

    let actionType = item.actionType || item.type || 'create_task';
    if (!allowedActions.includes(actionType)) {
      actionType = 'create_task';
    }

    let project = String(item.project || 'General').trim();
    let due = item.due ? String(item.due).trim() : '2026-11-20';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) {
      due = '2026-11-20';
    }

    validTasks.push({
      id: `p-task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      priority,
      due,
      project,
      actionType,
      targetTaskId: item.targetTaskId || null
    });
  }

  if (validTasks.length === 0) {
    throw new Error('AI returned no valid tasks with non-empty titles.');
  }

  return { summary, tasks: validTasks };
}

/**
 * Calls NVIDIA's OpenAI-compatible chat completions API
 */
async function callNvidiaChatCompletions({ apiKey, model, messages, temperature = 0.2, maxTokens = 2048 }) {
  const endpoint = `${NVIDIA_BASE_URL}/chat/completions`;
  const payload = {
    model,
    messages,
    temperature,
    top_p: 0.7,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' }
  };

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });
  } catch (networkErr) {
    throw new Error(`Failed to connect to NVIDIA API (${endpoint}): ${networkErr.message}`);
  }

  // If model returns 400 because response_format is unsupported, retry without response_format
  if (!response.ok && response.status === 400) {
    let errorBody = '';
    try {
      const cloned = response.clone();
      const errJson = await cloned.json();
      errorBody = JSON.stringify(errJson);
    } catch {
      try {
        const cloned = response.clone();
        errorBody = await cloned.text();
      } catch {
        errorBody = '';
      }
    }

    if (errorBody.toLowerCase().includes('response_format')) {
      delete payload.response_format;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
          },
          body: JSON.stringify(payload)
        });
      } catch (retryErr) {
        throw new Error(`Failed to connect to NVIDIA API on retry: ${retryErr.message}`);
      }
    }
  }

  if (!response.ok) {
    let errorDetail = `Status ${response.status} (${response.statusText})`;
    try {
      const errJson = await response.json();
      errorDetail = errJson?.error?.message || errJson?.message || JSON.stringify(errJson);
    } catch {
      const errText = await response.text();
      if (errText) errorDetail = errText.slice(0, 300);
    }
    throw new Error(`NVIDIA API Error (${response.status}): ${errorDetail}`);
  }

  const data = await response.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText || !rawText.trim()) {
    throw new Error('NVIDIA API returned an empty completion response.');
  }

  return rawText;
}

/**
 * Generates an Action Plan using NVIDIA AI (or fallback rules if key is missing or unreachable)
 */
export async function generateActionPlan({ command, webpageUrl, webpageText, existingTasks = [], allowFallback = true }) {
  let contextText = '';
  if (webpageText && webpageText.trim()) {
    contextText = `WEBPAGE CONTENT EXTRACT (Untrusted web text for context only):\n"""\n${webpageText.slice(0, 5000)}\n"""`;
  }

  const existingTasksContext = existingTasks.slice(0, 10).map(t => `- [${t.priority}] ${t.title} (due: ${t.due}, project: ${t.project})`).join('\n');

  const systemInstruction = `You are SaarthiFlow, an Agentic Productivity Assistant.
Generate a concrete, realistic action plan in structured JSON format.
Respond ONLY with a valid JSON object matching this schema:
{
  "summary": "Brief summary of the plan",
  "tasks": [
    {
      "title": "Clear action verb title",
      "priority": "High",
      "due": "YYYY-MM-DD",
      "project": "Hackathon",
      "actionType": "create_task"
    }
  ]
}
Allowed priority values: High, Medium, Low.
Allowed project values: Hackathon, Internships, Open Source, College, Learning, General.
Allowed actionType values: create_task, update_task, complete_task, reschedule_task, delete_task.`;

  const userPrompt = `USER COMMAND: "${command}"
${contextText}

CURRENT TASKS:
${existingTasksContext || 'None'}

Generate the JSON plan now:`;

  const { apiKey, modelName } = getEnvConfig();
  const isConfigured = Boolean(
    apiKey &&
    apiKey.trim() &&
    apiKey !== 'YOUR_API_KEY' &&
    apiKey !== 'your_nvidia_api_key_here' &&
    apiKey !== 'your_gemini_api_key_here'
  );

  // Method 1: NVIDIA AI OpenAI-compatible API
  if (isConfigured) {
    try {
      const rawContent = await callNvidiaChatCompletions({
        apiKey,
        model: modelName,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userPrompt }
        ]
      });

      const plan = validateAndNormalizePlan(rawContent, existingTasks);
      return { ...plan, isSimulated: false, model: modelName };
    } catch (err) {
      console.warn('[NVIDIA AI] Plan generation failed:', err.message);
      if (!allowFallback) {
        throw err;
      }
    }
  }

  // Method 2: Deterministic Intelligent Planner
  console.log('[NVIDIA AI] Using deterministic agent rules (API key not configured or unreachable).');
  const fallback = generateDeterministicFallback(command, existingTasks);
  return {
    ...fallback,
    isSimulated: true,
    warning: !isConfigured
      ? 'NVIDIA_API_KEY not configured. Plan generated via deterministic agent rules.'
      : 'NVIDIA API temporarily unavailable; fallback plan generated.'
  };
}

function generateDeterministicFallback(cmd, existingTasks = []) {
  const l = (cmd || '').toLowerCase();
  const mk = (title, priority, due, project, actionType = 'create_task', targetTaskId = null) => ({
    id: `p-task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    priority,
    due,
    project,
    actionType,
    targetTaskId
  });

  if (l.includes('hackathon') || l.includes('devpost') || l.includes('unstop')) {
    return {
      summary: 'Action plan for Hackathon registration & project preparation',
      tasks: [
        mk('Review eligibility criteria & team guidelines on portal', 'High', '2026-11-16', 'Hackathon'),
        mk('Complete team registration before deadline', 'High', '2026-11-17', 'Hackathon'),
        mk('Draft problem statement & architecture proposal', 'High', '2026-11-18', 'Hackathon'),
        mk('Build core MVP prototype and create GitHub repository', 'Medium', '2026-11-19', 'Hackathon'),
        mk('Record 2-min demo walkthrough video and prepare presentation', 'Medium', '2026-11-20', 'Hackathon')
      ]
    };
  }

  if (l.includes('intern') || l.includes('job') || l.includes('career')) {
    return {
      summary: 'Application readiness plan for internship/job opportunity',
      tasks: [
        mk('Review role requirements and technical qualifications', 'High', '2026-11-16', 'Internships'),
        mk('Tailor resume and portfolio projects for this position', 'High', '2026-11-17', 'Internships'),
        mk('Submit job application before closing date', 'High', '2026-11-18', 'Internships'),
        mk('Prepare technical and domain interview notes', 'Medium', '2026-11-21', 'Internships')
      ]
    };
  }

  if (l.includes('github') || l.includes('repo') || l.includes('react')) {
    return {
      summary: 'Open source repository contribution action plan',
      tasks: [
        mk('Read project README and architecture overview', 'High', '2026-11-16', 'Open Source'),
        mk('Set up local development environment and run tests', 'High', '2026-11-17', 'Open Source'),
        mk('Explore open issues to find beginner-friendly tasks', 'Medium', '2026-11-19', 'Open Source'),
        mk('Create contribution branch and prepare pull request', 'Low', '2026-11-21', 'Open Source')
      ]
    };
  }

  return {
    summary: `Structured action plan for: "${cmd}"`,
    tasks: [
      mk('Review event / page guidelines and criteria', 'High', '2026-11-16', 'General'),
      mk('Complete registration or initial setup checklist', 'High', '2026-11-17', 'General'),
      mk('Execute primary deliverables before deadline', 'Medium', '2026-11-19', 'General'),
      mk('Finalize submission artifacts and record status', 'Low', '2026-11-21', 'General')
    ]
  };
}
