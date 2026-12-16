import { evaluateSkillMatch, CandidateSkillWithSkill } from './skillMatchService';

describe('SkillMatchService', () => {
  const mockCandidateSkills: CandidateSkillWithSkill[] = [
    {
      candidateId: 'cand-1',
      skillId: 's1',
      proficiency: 'ADVANCED',
      years: 4,
      source: 'RESUME',
      createdAt: new Date(),
      updatedAt: new Date(),
      skill: {
        id: 's1',
        name: 'React',
        normalizedName: 'react',
        category: 'Frontend',
        createdAt: new Date(),
      },
    },
    {
      candidateId: 'cand-1',
      skillId: 's2',
      proficiency: 'EXPERT',
      years: 5,
      source: 'RESUME',
      createdAt: new Date(),
      updatedAt: new Date(),
      skill: {
        id: 's2',
        name: 'Node.js',
        normalizedName: 'node.js',
        category: 'Backend',
        createdAt: new Date(),
      },
    },
    {
      candidateId: 'cand-1',
      skillId: 's3',
      proficiency: 'INTERMEDIATE',
      years: 2,
      source: 'RESUME',
      createdAt: new Date(),
      updatedAt: new Date(),
      skill: {
        id: 's3',
        name: 'PostgreSQL',
        normalizedName: 'postgresql',
        category: 'Database',
        createdAt: new Date(),
      },
    },
  ];

  it('correctly matches EXACT and ALIAS skills and calculates score', async () => {
    const jobSkills = ['React', 'nodejs', 'postgres', 'Docker'];
    const result = await evaluateSkillMatch(mockCandidateSkills, jobSkills);

    expect(result.matchedSkills).toHaveLength(3);
    expect(result.missingSkills).toEqual(['Docker']);
    expect(result.skillScore).toBe(75); // 3 matched / 4 total = 75%
  });

  it('handles job with zero skills specified using neutral unavailable baseline', async () => {
    const result = await evaluateSkillMatch(mockCandidateSkills, []);
    expect(result.skillScore).toBe(50);
    expect(result.skillDataAvailable).toBe(false);
    expect(result.note).toBeTruthy();
    expect(result.matchedSkills).toHaveLength(0);
    expect(result.missingSkills).toHaveLength(0);
  });

  it('handles candidate with zero skills', async () => {
    const result = await evaluateSkillMatch([], ['React', 'TypeScript']);
    expect(result.skillScore).toBe(0);
    expect(result.missingSkills).toEqual(['React', 'TypeScript']);
    expect(result.matchedSkills).toHaveLength(0);
  });
});
