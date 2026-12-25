# Cloud City

**Play it: https://rohitpatil9121.github.io/cloud-city/**

A 3D city that behaves like a small cloud system. Cars are requests and buildings are services. Send traffic, knock buildings out, start a disaster, then add safeguards until 95% of visitors are served.

    npm install
    npm run dev      # http://localhost:3009
    npm test         # the simulation, no browser needed
    npm run build    # static files in dist, no server or keys needed

## What is what

| In the city | In the cloud (AWS name) |
|---|---|
| Tower on the roundabout | Load balancer (ELB) |
| Office towers | Servers (EC2) that Auto Scaling adds and removes |
| Radio tower at the gate | CDN (CloudFront) |
| Kiosk | Cache (ElastiCache) |
| Round tank | Database and standby (RDS Multi-AZ) |
| The two islands | Availability Zones |

## How it works

- `src/sim.ts` is the whole simulation in plain numbers: capacity, scaling, failover and the advice after a disaster. It draws nothing, which is why it can be tested.
- `src/city.ts` draws that simulation with Three.js and never decides anything.
- `src/App.tsx` and `src/content.ts` hold the controls and the words.

## What is simplified

The behaviour is real and the numbers are not. A server here handles 100 requests a second and opens in 2.5 seconds; a real one takes a minute or more. A real failover also takes about a minute, not 3 seconds.
