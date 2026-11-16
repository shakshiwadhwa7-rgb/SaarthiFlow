import 'dotenv/config';
import * as gemini from './gemini.js';
import * as db from './db.js';

async function runNvidiaTests() {
  console.log('====================================================');
  console.log('🧪 TESTING NVIDIA AI INTEGRATION & PLAN GENERATION');
  console.log('====================================================\n');

  // Test 1: Deterministic fallback when key is not configured or placeholder
  console.log('Test 1: Fallback planner when NVIDIA_API_KEY is placeholder...');
  const originalKey = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API_KEY = 'your_nvidia_api_key_here';

  const fallbackPlan = await gemini.generateActionPlan({
    command: 'Build hackathon submission for AI Agent',
    allowFallback: true
  });

  if (!fallbackPlan.summary || !Array.isArray(fallbackPlan.tasks) || fallbackPlan.tasks.length === 0) {
    throw new Error('Fallback plan format is invalid!');
  }
  if (!fallbackPlan.isSimulated) {
    throw new Error('Expected isSimulated: true when API key is placeholder');
  }
  console.log(`✓ Fallback planner generated ${fallbackPlan.tasks.length} tasks:`);
  console.log(`  Summary: "${fallbackPlan.summary}"`);
  console.log(`  Sample task: "${fallbackPlan.tasks[0].title}" [${fallbackPlan.tasks[0].priority}] (due: ${fallbackPlan.tasks[0].due}, project: ${fallbackPlan.tasks[0].project})`);

  // Test 2: Error handling when API key is invalid and allowFallback: false
  console.log('\nTest 2: Error handling when API key is invalid and allowFallback: false...');
  process.env.NVIDIA_API_KEY = 'nvapi-invalid-test-key-12345';
  let caughtError = false;
  try {
    await gemini.generateActionPlan({
      command: 'Create open source pull request',
      allowFallback: false
    });
  } catch (err) {
    caughtError = true;
    console.log(`✓ Caught expected API error properly: "${err.message}"`);
  }
  if (!caughtError) {
    throw new Error('Expected generateActionPlan to throw error when allowFallback: false');
  }

  // Test 3: Error handling when API key is invalid and allowFallback: true
  console.log('\nTest 3: Graceful fallback when API fails with allowFallback: true...');
  const failedApiPlan = await gemini.generateActionPlan({
    command: 'Review GitHub pull request',
    allowFallback: true
  });
  if (!failedApiPlan.isSimulated || !failedApiPlan.warning) {
    throw new Error('Expected isSimulated: true and warning message on API failure');
  }
  console.log(`✓ Gracefully fell back with warning: "${failedApiPlan.warning}"`);

  // Test 4: Live call to NVIDIA if valid key is set in environment
  process.env.NVIDIA_API_KEY = originalKey;
  const isRealKeyConfigured = Boolean(
    process.env.NVIDIA_API_KEY &&
    process.env.NVIDIA_API_KEY.startsWith('nvapi-') &&
    process.env.NVIDIA_API_KEY !== 'your_nvidia_api_key_here'
  );

  if (isRealKeyConfigured) {
    console.log(`\nTest 4: Real NVIDIA AI call using model "${process.env.NVIDIA_MODEL || 'meta/llama-3.1-70b-instruct'}"...`);
    const livePlan = await gemini.generateActionPlan({
      command: 'Design and deploy fullstack React dashboard',
      allowFallback: false
    });
    if (livePlan.isSimulated) {
      throw new Error('Expected isSimulated: false for live NVIDIA generation');
    }
    console.log(`✓ Live NVIDIA AI Plan generated successfully!`);
    console.log(`  Model: ${livePlan.model}`);
    console.log(`  Summary: ${livePlan.summary}`);
    console.log(`  Tasks (${livePlan.tasks.length}):`);
    livePlan.tasks.forEach((t, i) => {
      console.log(`    ${i + 1}. [${t.priority}] ${t.title} (${t.project}, due: ${t.due}, action: ${t.actionType})`);
    });
  } else {
    console.log('\nTest 4: Skipping live NVIDIA API call (no active nvapi-* key found in environment).');
    console.log('ℹ️  Once NVIDIA_API_KEY is populated with your key, live calls will execute automatically.');
  }

  // Test 5: Verify task schema and compatibility with SaarthiFlow DB proposals
  console.log('\nTest 5: Compatibility with SaarthiFlow DB & Proposal workflow...');
  const proposal = await db.createProposal({
    title: 'NVIDIA Integration Validation Proposal',
    source: 'Test Suite',
    tasks: fallbackPlan.tasks
  });
  if (!proposal.id || proposal.status !== 'pending') {
    throw new Error('Proposal creation failed');
  }
  console.log(`✓ Proposal created with status "${proposal.status}" and ${proposal.tasks.length} tasks.`);

  // Test approving proposal
  const approval = await db.decideProposal(proposal.id, true);
  if (!approval.success || approval.status !== 'approved') {
    throw new Error('Proposal approval failed');
  }
  console.log(`✓ Proposal approved. Executed ${approval.createdTasks.length} database operations.`);

  // Cleanup approved tasks
  const allTasks = await db.getTasks();
  for (const t of fallbackPlan.tasks) {
    const found = allTasks.find(item => item.title === t.title);
    if (found) await db.deleteTask(found.id);
  }
  console.log('✓ Cleanup completed.');

  console.log('\n====================================================');
  console.log('🎉 ALL NVIDIA AI INTEGRATION TESTS PASSED!');
  console.log('====================================================\n');
}

runNvidiaTests().catch(err => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
