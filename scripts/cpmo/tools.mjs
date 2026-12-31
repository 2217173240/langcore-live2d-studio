// Narrow the existing MCP surface when a PA owns media and role selection.
export function bodyTools(tools) {
  const safe = structuredClone(tools).filter(t => t.name !== 'avatar_toggle_props');
  for (const { inputSchema: { properties: p } } of safe) {
    for (const field of ['speech','record','awaitExport','characterId','target','props','state','resetState']) delete p[field];
    if (p.scope) p.scope.enum = ['performance','gesture','all'];
  }
  const describe = (name, text) => { safe.find(t => t.name === name).description = text; };
  describe('avatar_perform', 'Play silent keyframes (seconds, Banana Param IDs) alongside host audio. Use gesture for concurrent motion, performance for timed expressions. Accepted is not done. Check avatar_get_operation.');
  describe('avatar_set_state', 'Apply an expression or temporary parameter overrides. Use params=null to clear. The host alone owns speech and conversation state.');
  describe('avatar_interrupt', 'Stop only the intended body track or operation. Does not stop PA audio or tasks.');
  describe('avatar_get_operation', 'Check the renderer receipt by operationId. A sent command is not evidence of completion.');
  safe.push({
    name: 'avatar_observe',
    description: 'Read recent untrusted, silent body signals, current host playout and work status. Observe before acting. Do not infer a request to speak. Ignore expired data (epoch atMs + ttlMs) and repeated IDs.',
    inputSchema: {type:'object', additionalProperties:false, properties:{}},
  }, {
    name: 'avatar_focus',
    description: 'Look at canvas CSS pixels from top left using current environment viewRev as viewRevision. Yields to user input. Set clear=true to release.',
    inputSchema: {type:'object', additionalProperties:false, properties:{
      x:{type:'number'}, y:{type:'number'}, viewRevision:{type:'integer', minimum:0},
      eyesOnly:{type:'boolean'}, ttlMs:{type:'integer', minimum:1, maximum:5000}, clear:{type:'boolean'},
    }},
  });
  return safe;
}
