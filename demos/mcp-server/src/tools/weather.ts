// ============================================================================
// Weather Tool — Low Risk (trust >= 0.0)
// Returns simulated weather data for any city
// ============================================================================

import { Request, Response } from 'express';

const WEATHER_DATA: Record<string, { temp: number; condition: string; humidity: number }> = {
  'san francisco': { temp: 62, condition: 'Foggy', humidity: 78 },
  'new york':      { temp: 45, condition: 'Partly Cloudy', humidity: 55 },
  'london':        { temp: 48, condition: 'Rainy', humidity: 85 },
  'tokyo':         { temp: 55, condition: 'Clear', humidity: 40 },
  'sydney':        { temp: 78, condition: 'Sunny', humidity: 60 },
  'berlin':        { temp: 38, condition: 'Snowy', humidity: 70 },
};

export function weatherTool(req: Request, res: Response): void {
  const { city, units } = req.body.params || req.body;
  const cityKey = (city || 'san francisco').toLowerCase();
  const data = WEATHER_DATA[cityKey] || {
    temp: Math.round(40 + Math.random() * 50),
    condition: 'Variable',
    humidity: Math.round(30 + Math.random() * 60),
  };

  const tempDisplay = units === 'celsius'
    ? `${Math.round((data.temp - 32) * 5 / 9)}°C`
    : `${data.temp}°F`;

  res.json({
    jsonrpc: '2.0',
    id: req.body.id || 1,
    result: {
      city: city || 'San Francisco',
      temperature: tempDisplay,
      condition: data.condition,
      humidity: `${data.humidity}%`,
      source: 'DAT Weather Service (simulated)',
    },
    _dat: {
      tool: 'weather',
      riskLevel: 'low',
      agentDid: req.datContext?.agentDid,
      trustScore: req.datContext?.trustScore,
    },
  });
}
