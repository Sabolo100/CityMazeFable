// City presets. Adding a new playable map = adding one entry here.
// bbox is [south, west, north, east]. Keep spans around 0.012–0.02 degrees:
// big enough for a real maze, small enough for a fast Overpass download.

export const CITIES = [
  {
    id: 'manhattan',
    name: 'Manhattan',
    area: 'Midtown',
    country: 'USA',
    bbox: [40.744, -73.993, 40.758, -73.975],
    blurb: 'The famous grid — but nearly every street is one-way.',
  },
  {
    id: 'paris',
    name: 'Paris',
    area: 'Le Marais',
    country: 'France',
    bbox: [48.853, 2.349, 48.865, 2.367],
    blurb: 'Medieval lanes between Beaubourg and the Place des Vosges.',
  },
  {
    id: 'london',
    name: 'London',
    area: 'Soho & Covent Garden',
    country: 'UK',
    bbox: [51.509, -0.142, 51.519, -0.124],
    blurb: 'The cabbie heartland. The Knowledge starts here.',
  },
  {
    id: 'rome',
    name: 'Rome',
    area: 'Centro Storico',
    country: 'Italy',
    bbox: [41.893, 12.466, 41.905, 12.482],
    blurb: 'Pantheon, Piazza Navona, and two thousand years of detours.',
  },
  {
    id: 'barcelona',
    name: 'Barcelona',
    area: 'Barri Gòtic & Born',
    country: 'Spain',
    bbox: [41.378, 2.169, 41.389, 2.183],
    blurb: 'Gothic alleys tangled against the edge of the Eixample.',
  },
  {
    id: 'budapest',
    name: 'Budapest',
    area: 'Belváros',
    country: 'Hungary',
    bbox: [47.488, 19.048, 47.501, 19.065],
    blurb: 'From Váci utca to Astoria along the Pest riverbank.',
  },
];

export const LEVELS = [
  {
    id: 1,
    name: 'Stroller',
    title: 'Beginner',
    desc: 'Every street runs both ways. Just find the route.',
  },
  {
    id: 2,
    name: 'Driver',
    title: 'Intermediate',
    desc: 'Real one-way streets apply. Watch the arrows.',
  },
  {
    id: 3,
    name: 'Cabbie',
    title: 'Advanced',
    desc: 'One-ways plus surprise road closures. Detour or die trying.',
  },
];
