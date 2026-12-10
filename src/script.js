(() => {
  const qs = sel => document.querySelector(sel);
  const qsa = sel => Array.from(document.querySelectorAll(sel));
  const el = (tag, cls) => { const e = document.createElement(tag); if(cls) e.className=cls; return e; };

  const palette = ["#4f46e5","#0ea5e9","#ef4444","#f97316","#06b6d4","#8b5cf6","#f59e0b","#10b981","#f43f5e","#6366f1","#14b8a6","#ec4899"];

  const colorFor = (() => {
    const cache = {};
    return (name) => {
      if(!name) return palette[0];
      if(cache[name]) return cache[name];
      let hash = 0;
      for(let i=0; i<name.length; i++) hash = ((hash << 5) - hash) + name.charCodeAt(i);
      const idx = Math.abs(hash) % palette.length;
      cache[name] = palette[idx];
      return cache[name];
    };
  })();

  const toggleDark = qs('#toggle-dark');
  const statusEl = qs('#status');
  const dayTabsEl = qs('#day-tabs');
  const weekHeaderEl = qs('#week-header');
  const prevWeekBtn = qs('#prev-week');
  const nextWeekBtn = qs('#next-week');
  const distanceSortSel = qs('#distance-sort');
  const gymLimitSel = qs('#gym-limit');
  
  // Master manifest for multi-week navigation
  let masterManifest = null;
  let currentWeekIndex = 0;

  const startHourSel = qs('#start-hour');
  const endHourSel = qs('#end-hour');
  for(let h=0; h<=23; h++) {
    const o = document.createElement('option');
    o.value = h;
    o.textContent = (h%12||12) + (h<12?'am':'pm');
    startHourSel.appendChild(o.cloneNode(true));
    endHourSel.appendChild(o.cloneNode(true));
  }
  startHourSel.value = 5;
  endHourSel.value = 22;

  const THEME_KEY = 'swimcal_theme';
  function setTheme(isDark) {
    if(isDark) document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }
  setTheme(localStorage.getItem(THEME_KEY) === 'dark');
  toggleDark.addEventListener('click', () => setTheme(!document.documentElement.classList.contains('dark')));

  // Store parsed data globally for filtering
  let allData = [];
  let allGyms = [];
  let allClasses = [];
  let weekManifest = null;
  let currentDayIndex = 0;
  let distancesData = null; // Store distances data
  let classDescriptions = {}; // Store class descriptions
  let poolSchedules = null; // Weekly pool hours from rec center pages
  let locationStatus = 'unknown'; // 'unknown', 'loading', 'granted', 'denied', 'cached'
  let userLocation = null;

  // Store static (Google Maps) distances data
  let staticDistancesData = null;
  let homeLocation = null; // User's home location from static data
  
  // Load distances data - uses static Google Maps data when at home, dynamic when away
  async function loadDistancesData() {
    // First load static Google Maps data (always available as fallback)
    try {
      const response = await fetchData('data/rec_centers_distances.json');
      if (response.ok) {
        staticDistancesData = await response.json();
        distancesData = staticDistancesData; // Use as default
        
        // Parse home location from origin address
        // Origin is "1220 Lafayette St, Denver, CO 80218"
        // Exact GPS coordinates from user's location
        homeLocation = { lat: 39.735607, lng: -104.970528 }; // 1220 Lafayette St, Denver (exact coordinates)
        
        console.log('Loaded static Google Maps distances for', staticDistancesData.centers?.length, 'centers');
      }
    } catch(e) {
      console.log('No static distances data available');
    }
    
    // Then check if user is away from home - if so, use dynamic distances
    // IMPORTANT: This will check location and use static data if at home
    if (typeof GeoService !== 'undefined') {
      await checkLocationAndLoadDistances();
    } else {
      // If GeoService not available, just use static data
      distancesData = staticDistancesData;
    }
  }
  
  // Check if user is at home or away, load appropriate distances
  async function checkLocationAndLoadDistances() {
    locationStatus = 'loading';
    updateLocationIndicator();
    
    try {
      const userPos = await GeoService.getCurrentPosition();
      userLocation = userPos;
      
      // ALWAYS check if user is at home FIRST, before using any cached dynamic data
      if (homeLocation && staticDistancesData) {
        const distanceFromHome = GeoService.haversineDistance(
          userPos.lat, userPos.lng,
          homeLocation.lat, homeLocation.lng
        );
        
        if (distanceFromHome <= 0.1) {
          // User is at home - use accurate Google Maps data
          distancesData = staticDistancesData;
          locationStatus = 'home';
          
          // Clear any cached dynamic data since we're using static
          if (typeof GeoService !== 'undefined') {
            GeoService.clearCache();
          }
          
          updateLocationIndicator();
          
          // Re-apply filters to update the display with Google Maps data
          if (allData.length > 0) {
            applyFilters();
          }
          return; // IMPORTANT: Return early, don't load dynamic distances
        }
      }
      
      // Only get here if user is away from home - use dynamic distances
      await loadDynamicDistances(false);
      
    } catch (e) {
      console.log('Could not get location, using static data:', e.message);
      distancesData = staticDistancesData; // Fall back to static data
      locationStatus = 'denied';
      updateLocationIndicator();
    }
  }
  
  // Load dynamic distances based on user's current location
  async function loadDynamicDistances(forceRefresh = false) {
    if (typeof GeoService === 'undefined') {
      console.log('GeoService not available');
      return;
    }
    
    locationStatus = 'loading';
    updateLocationIndicator();
    
    try {
      const result = await GeoService.getDistances((msg, pct) => {
        console.log(`[Geo] ${msg} (${pct}%)`);
      }, forceRefresh);
      
      if (result.data) {
        distancesData = result.data;
        userLocation = result.userLocation;
        locationStatus = result.source === 'cache' ? 'cached' : 'granted';
        console.log(`Loaded ${result.source} distances for ${distancesData.centers?.length} centers`);
        
        // Re-apply filters to update the display with new distances
        if (allData.length > 0) {
          applyFilters();
        }
      } else {
        locationStatus = 'denied';
        console.log('Could not get location-based distances:', result.error);
      }
    } catch (e) {
      locationStatus = 'denied';
      console.error('Error loading dynamic distances:', e);
    }
    
    updateLocationIndicator();
  }
  
  // Update the location indicator in the UI
  function updateLocationIndicator() {
    let indicator = qs('#location-indicator');
    if (!indicator) return;
    
    const hasApiKey = typeof GeoService !== 'undefined' && GeoService.hasApiKey();
    
    switch (locationStatus) {
      case 'loading':
        indicator.innerHTML = '📍 <span>Getting location...</span>';
        indicator.className = 'location-indicator loading';
        break;
      case 'home':
        indicator.innerHTML = '🏠 <span>At home</span> <button id="refresh-location" title="Refresh location">↻</button>';
        indicator.className = 'location-indicator home';
        break;
      case 'granted':
        indicator.innerHTML = '📍 <span>Your location</span> <button id="refresh-location" title="Refresh location">↻</button>' + 
          (!hasApiKey ? ' <button id="setup-api-key" title="Add API key for accurate times">⚙️</button>' : '');
        indicator.className = 'location-indicator active';
        break;
      case 'cached':
        indicator.innerHTML = '📍 <span>Away (cached)</span> <button id="refresh-location" title="Refresh location">↻</button>' +
          (!hasApiKey ? ' <button id="setup-api-key" title="Add API key for accurate times">⚙️</button>' : '');
        indicator.className = 'location-indicator cached';
        break;
      case 'denied':
        indicator.innerHTML = '📍 <span>Location off</span> <button id="refresh-location" title="Try again">↻</button>';
        indicator.className = 'location-indicator denied';
        break;
      default:
        indicator.innerHTML = '📍 <span>Enable location</span>';
        indicator.className = 'location-indicator unknown';
    }
    
    // Add click handler for refresh button
    const refreshBtn = indicator.querySelector('#refresh-location');
    if (refreshBtn) {
      refreshBtn.onclick = (e) => {
        e.stopPropagation();
        loadDynamicDistances(true);
      };
    }
    
    // Add click handler for API key setup
    const apiKeyBtn = indicator.querySelector('#setup-api-key');
    if (apiKeyBtn) {
      apiKeyBtn.onclick = (e) => {
        e.stopPropagation();
        showApiKeyModal();
      };
    }
  }
  
  // Show modal for API key setup
  function showApiKeyModal() {
    const existingModal = qs('.event-modal-overlay');
    if (existingModal) existingModal.remove();
    
    const currentKey = typeof GeoService !== 'undefined' ? GeoService.getApiKey() || '' : '';
    
    const overlay = el('div', 'event-modal-overlay');
    const modal = el('div', 'event-modal api-key-modal');
    
    modal.innerHTML = `
      <button class="modal-close" title="Close">&times;</button>
      <h2 class="modal-title">🔑 OpenRouteService API Key</h2>
      <div class="api-key-info">
        <p>For <strong>accurate</strong> driving/biking/walking times, add a free OpenRouteService API key.</p>
        <p class="api-key-note">Without an API key, times are estimated from straight-line distances.</p>
        <ol>
          <li>Go to <a href="https://openrouteservice.org/dev/#/signup" target="_blank">openrouteservice.org</a></li>
          <li>Sign up for a free account</li>
          <li>Copy your API key from the dashboard</li>
          <li>Paste it below</li>
        </ol>
        <p class="api-key-free">✓ Free tier: 2,000 requests/day (plenty for personal use)</p>
      </div>
      <div class="api-key-input-group">
        <input type="text" id="api-key-input" placeholder="Paste your API key here" value="${currentKey}" />
      </div>
      <div class="modal-actions">
        <button class="modal-btn primary" id="save-api-key">💾 Save Key</button>
        ${currentKey ? '<button class="modal-btn secondary" id="clear-api-key">🗑️ Clear Key</button>' : ''}
        <button class="modal-btn tertiary cancel-btn">Cancel</button>
      </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    // Save handler
    modal.querySelector('#save-api-key').addEventListener('click', () => {
      const key = modal.querySelector('#api-key-input').value.trim();
      if (key) {
        GeoService.setApiKey(key);
        GeoService.clearCache(); // Clear cache to recalculate with new API
        overlay.remove();
        loadDynamicDistances(true); // Recalculate with new API key
      }
    });
    
    // Clear handler
    const clearBtn = modal.querySelector('#clear-api-key');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        GeoService.clearApiKey();
        GeoService.clearCache();
        overlay.remove();
        loadDynamicDistances(true);
      });
    }
    
    // Close handlers
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    modal.querySelector('.modal-close').addEventListener('click', () => overlay.remove());
    modal.querySelector('.cancel-btn').addEventListener('click', () => overlay.remove());
  }

  let gymSchedules = null;

  async function loadGymSchedules() {
    try {
      const response = await fetchData('data/gym_schedules.json');
      if (response.ok) gymSchedules = await response.json();
    } catch (e) {
      console.log('No gymnasium schedules available');
    }
  }

  async function loadPoolSchedules() {
    try {
      const response = await fetchData('data/pool_schedules.json');
      if (response.ok) {
        poolSchedules = await response.json();
      }
    } catch (e) {
      console.log('No pool schedules available');
    }
  }

  function formatLongDate(iso) {
    if (!iso) return '';
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function lanePhrase(note) {
    if (!note) return '';
    const match = note.match(/\b(?:no|\d+\s*[–-]\s*\d+|\d+|one|two|three|four|five|six)\s+(?:lap\s+)?lanes?\b/i);
    if (!match) return '';
    const lower = match[0].toLowerCase().replace(/\s+/g, ' ').trim();
    const hasLap = /\blap\b/.test(lower);
    return lower
      .replace(/^(no|one|two|three|four|five|six)\b/, word => word.charAt(0).toUpperCase() + word.slice(1))
      .replace(/\blanes?\b/, word => hasLap ? word : word.charAt(0).toUpperCase() + word.slice(1));
  }

  function poolEventTitle(item) {
    const lanes = item.isPool ? lanePhrase(item.note) : '';
    if (!lanes || /lane/i.test(item.className || '')) return item.className;
    return `${item.className} (${lanes})`;
  }

  function seasonCovers(season, date) {
    if (!season.valid_from || date < season.valid_from) return false;
    if (!season.valid_through) return true;
    return date <= season.valid_through;
  }

  // Weekly pool blocks for the day being viewed. Posted on each rec center page, not GroupEx.
  function poolEventsForDay(dayData) {
    if (!poolSchedules || !dayData?.date || !dayData?.day_name) return [];
    const date = dayData.date;
    const closure = (poolSchedules.closures || []).find(c => c.date === date);
    const events = [];

    (poolSchedules.centers || []).forEach(center => {
      const seasons = (center.seasons && center.seasons.length)
        ? center.seasons
        : [{
            valid_from: center.valid_from,
            valid_through: center.valid_through,
            pools: center.pools,
            label: poolSchedules.season || ''
          }];

      const centerClosure = (center.closures || []).find(c => date >= c.from && date <= c.through);
      const gymClasses = (dayData.events || []).filter(ev => (ev.location || ev.location_name) === center.gym);
      const gymClosed = gymClasses.length > 0 && gymClasses.every(ev => ev.cancelled);
      const cancelled = Boolean(closure) || Boolean(centerClosure) || gymClosed;
      const closureReason = closure?.reason || centerClosure?.reason || (gymClosed ? 'Recreation center is closed' : '');

      const covering = seasons.filter(season => seasonCovers(season, date));
      let season = covering.sort((a, b) => (b.valid_from || '').localeCompare(a.valid_from || ''))[0];
      let staleThrough = '';
      if (!season) {
        const past = seasons.filter(item => item.valid_through && item.valid_through < date && !item.closed && (item.pools || []).length);
        season = past.sort((a, b) => b.valid_through.localeCompare(a.valid_through))[0];
        if (season) staleThrough = season.valid_through;
      }
      if (!season || season.closed) return;

      (season.pools || center.pools || []).forEach(pool => {
        const blocks = pool.days?.[dayData.day_name] || [];
        blocks.forEach(block => {
          events.push({
            gym: center.gym,
            className: block.name,
            category: 'Pool',
            studio: pool.name,
            instructor: '',
            start: block.start,
            end: block.end,
            cancelled,
            requiresSignup: false,
            classFull: false,
            joinWaitlist: false,
            isPool: true,
            pool: pool.id,
            poolKind: block.kind || 'swim',
            note: block.note || '',
            scheduleUrl: center.url,
            seasonLabel: season.label || poolSchedules.season || '',
            staleThrough,
            closureReason
          });
        });
      });
    });

    return events;
  }

  // Open-gym hours from the Gymnasium poster. Reserved programs stay with classes.
  function gymEventsForDay(dayData) {
    if (!gymSchedules || !dayData?.date || !dayData?.day_name) return [];
    const date = dayData.date;
    const events = [];
    (gymSchedules.centers || []).forEach(center => {
      const seasons = center.seasons || [];
      const covering = seasons.filter(season => seasonCovers(season, date));
      let season = covering.sort((a, b) => (b.valid_from || '').localeCompare(a.valid_from || ''))[0];
      let staleThrough = '';
      if (!season) {
        const past = seasons.filter(item => item.valid_through && item.valid_through < date && (item.days && Object.keys(item.days).length));
        season = past.sort((a, b) => b.valid_through.localeCompare(a.valid_through))[0];
        if (season) staleThrough = season.valid_through;
      }
      if (!season) return;
      (season.days?.[dayData.day_name] || []).forEach(block => {
        events.push({
          gym: center.gym,
          className: block.name,
          category: 'Gymnasium',
          studio: 'Gymnasium',
          instructor: '',
          start: block.start,
          end: block.end,
          cancelled: false,
          requiresSignup: false,
          classFull: false,
          joinWaitlist: false,
          isGym: true,
          note: block.note || '',
          description: block.note || '',
          scheduleUrl: center.url,
          seasonLabel: season.label || 'Gymnasium',
          staleThrough
        });
      });
    });
    return events;
  }

  // Load class descriptions
  async function loadClassDescriptions() {
    try {
      const response = await fetchData('data/class_descriptions.json');
      if (response.ok) {
        classDescriptions = await response.json();
        console.log('Loaded descriptions for', Object.keys(classDescriptions).length, 'classes');
      }
    } catch(e) {
      console.log('No class descriptions available');
    }
  }

  // Get description for a class (tries exact match, then partial match)
  function getClassDescription(className) {
    if (!className) return null;
    
    // Try exact match first
    if (classDescriptions[className]) {
      return classDescriptions[className];
    }
    
    // Try partial match (e.g., "Zumba Gold®" matches "Zumba Gold")
    const lowerName = className.toLowerCase();
    for (const [key, desc] of Object.entries(classDescriptions)) {
      if (lowerName.includes(key.toLowerCase()) || key.toLowerCase().includes(lowerName)) {
        return desc;
      }
    }
    
    return null;
  }

  // Get distance info for a gym
  function getDistanceInfo(gymName) {
    if (!distancesData || !distancesData.centers) return null;
    
    // Try to match gym name (handle slight variations)
    const center = distancesData.centers.find(c => {
      const centerName = c.name.replace(' Recreation Center', '').toLowerCase();
      const searchName = gymName.toLowerCase();
      return centerName.includes(searchName) || searchName.includes(centerName);
    });
    
    return center || null;
  }

  // Get sorted gyms based on distance type
  function getSortedGymsByDistance(gymNames, sortType) {
    if (!distancesData || !distancesData.centers || sortType === 'name') {
      return gymNames.slice().sort();
    }
    
    const gymsWithDistance = gymNames.map(name => {
      const info = getDistanceInfo(name);
      let sortValue = Infinity;
      
      if (info) {
        switch(sortType) {
          case 'driving':
            sortValue = info.driving_minutes || Infinity;
            break;
          case 'biking':
            sortValue = info.biking_minutes || Infinity;
            break;
          case 'walking':
            sortValue = info.walking_minutes || Infinity;
            break;
        }
      }
      
      return { name, sortValue, info };
    });
    
    gymsWithDistance.sort((a, b) => a.sortValue - b.sortValue);
    return gymsWithDistance.map(g => g.name);
  }

  function parseJsonSchedule(dayData) {
    // dayData is now the day object with events array
    const events = dayData.events || [];
    
    allData = events.map(ev => ({
      gym: ev.location || ev.location_name || 'Unknown',
      className: ev.class_name || ev.title || 'Event',
      category: ev.category || '',
      studio: ev.studio || '',
      instructor: ev.instructor || '',
      start: ev.start_time,
      end: ev.end_time,
      cancelled: ev.cancelled || false,
      requiresSignup: ev.requires_signup || false,
      classFull: ev.class_full || false,
      joinWaitlist: ev.join_waitlist || false,
      detailUrl: ev.detail_url || '',
      description: ev.description || ''
    }));
    allData = allData.concat(poolEventsForDay(dayData), gymEventsForDay(dayData));
    
    // Get unique gyms and classes sorted. Pool and gymnasium hours have their own toggles.
    allGyms = [...new Set(allData.map(d => d.gym))].sort();
    allClasses = [...new Set(allData.filter(d => !d.isPool && !d.isGym).map(d => d.className))].sort();
    
    return groupDataByGym(allData);
  }
  
  function groupDataByGym(data, skipLimit = false) {
    const gymsMap = {};
    data.forEach(item => {
      if(!gymsMap[item.gym]) gymsMap[item.gym] = [];
      gymsMap[item.gym].push(item);
    });
    
    // Get sort type and limit
    const sortType = distanceSortSel ? distanceSortSel.value : 'biking';
    const limitValue = gymLimitSel ? gymLimitSel.value : '5';
    const limit = limitValue === 'all' ? Infinity : parseInt(limitValue, 10);
    
    // Sort gyms by selected distance type
    let gymNames = Object.keys(gymsMap);
    gymNames = getSortedGymsByDistance(gymNames, sortType);
    
    // Apply limit (unless gyms were manually selected)
    if (!skipLimit && limit < gymNames.length) {
      gymNames = gymNames.slice(0, limit);
    }
    
    const gyms = gymNames.map(g => ({
      gym: g,
      items: gymsMap[g]
    }));
    return { gyms };
  }

  function normalizeTimeString(s) {
    if(!s) return s;
    s = s.replace(/\s+/g,'').toLowerCase().replace(/\./g,'');
    // Handle times like "6pm" -> "6:00pm"
    if(/^\d{1,2}(am|pm)$/.test(s)) s = s.replace(/(\d{1,2})(am|pm)/,'$1:00$2');
    return s;
  }
  function timeToMinutes(t) {
    if(!t) return 0;
    t = normalizeTimeString(t);
    // Match patterns like "6:00pm", "12:30am", etc.
    const m = t.match(/(\d{1,2}):(\d{2})(am|pm)/i);
    if(!m) {
      console.warn('Could not parse time:', t);
      return 0;
    }
    let hh = parseInt(m[1],10);
    const mm = parseInt(m[2],10);
    const ampm = m[3].toLowerCase();
    
    // Convert to 24-hour format
    if(ampm === 'pm' && hh !== 12) hh += 12;
    if(ampm === 'am' && hh === 12) hh = 0;
    
    const result = hh * 60 + mm;
    return result;
  }

  const calendarRoot = qs('#calendar-root');

  function clearCalendar() {
    calendarRoot.innerHTML = '';
  }
  
  // Create Google Maps directions link based on travel mode
  function createGoogleMapsDirectionsLink(destination, travelMode) {
    const encodedDest = encodeURIComponent(destination);
    let mode = 'driving';
    
    switch(travelMode) {
      case 'walking':
        mode = 'walking';
        break;
      case 'biking':
        mode = 'bicycling';
        break;
      default:
        mode = 'driving';
    }
    
    // Uses current location as origin (empty origin parameter)
    return `https://www.google.com/maps/dir/?api=1&destination=${encodedDest}&travelmode=${mode}`;
  }

  // Calculate columns for overlapping events
  function calculateEventColumns(items, startHour, endHour) {
    const positions = [];
    const activeEvents = []; // Track events that are currently "active" (not yet ended)
    
    items.forEach((item, idx) => {
      const startMins = timeToMinutes(item.start);
      const endMins = timeToMinutes(item.end);
      
      // Skip events outside visible range
      if (endMins <= startHour * 60 || startMins >= endHour * 60) {
        positions[idx] = { column: 0, totalColumns: 1 };
        return;
      }
      
      // Remove events that have ended before this one starts
      const stillActive = activeEvents.filter(e => e.endMins > startMins);
      
      // Find the first available column
      const usedColumns = new Set(stillActive.map(e => e.column));
      let column = 0;
      while (usedColumns.has(column)) {
        column++;
      }
      
      // Add this event to active list
      const eventInfo = { idx, startMins, endMins, column };
      stillActive.push(eventInfo);
      activeEvents.length = 0;
      activeEvents.push(...stillActive);
      
      positions[idx] = { column, totalColumns: 1 }; // totalColumns updated later
    });
    
    // Second pass: calculate total columns for each group of overlapping events
    items.forEach((item, idx) => {
      const startMins = timeToMinutes(item.start);
      const endMins = timeToMinutes(item.end);
      
      // Find all events that overlap with this one
      let maxColumn = positions[idx].column;
      items.forEach((other, otherIdx) => {
        if (idx === otherIdx) return;
        const otherStart = timeToMinutes(other.start);
        const otherEnd = timeToMinutes(other.end);
        
        // Check if they overlap
        if (startMins < otherEnd && endMins > otherStart) {
          maxColumn = Math.max(maxColumn, positions[otherIdx].column);
        }
      });
      
      positions[idx].totalColumns = maxColumn + 1;
    });
    
    // Third pass: ensure all overlapping events have the same totalColumns
    items.forEach((item, idx) => {
      const startMins = timeToMinutes(item.start);
      const endMins = timeToMinutes(item.end);
      
      items.forEach((other, otherIdx) => {
        if (idx === otherIdx) return;
        const otherStart = timeToMinutes(other.start);
        const otherEnd = timeToMinutes(other.end);
        
        if (startMins < otherEnd && endMins > otherStart) {
          const maxCols = Math.max(positions[idx].totalColumns, positions[otherIdx].totalColumns);
          positions[idx].totalColumns = maxCols;
          positions[otherIdx].totalColumns = maxCols;
        }
      });
    });
    
    return positions;
  }

  function appendScheduleEvent(grid, item, gymName, gymColor, pos, startHour, endHour, hourHeight) {
    const startMins = timeToMinutes(item.start);
    const endMins = timeToMinutes(item.end);
    if (endMins <= startHour * 60 || startMins >= endHour * 60) return;

    const visibleStart = Math.max(startMins, startHour * 60);
    const visibleEnd = Math.min(endMins, endHour * 60);
    const topPx = (visibleStart - startHour * 60) / 60 * hourHeight;
    const heightPx = Math.max(item.isPool || item.isGym ? 18 : 24, (visibleEnd - visibleStart) / 60 * hourHeight);

    const ev = el('div', 'event');
    if (item.isPool) {
      ev.classList.add('pool-event', item.pool === 'lap' ? 'pool-lap' : 'pool-leisure');
      if (item.staleThrough) {
        ev.classList.add('pool-stale');
        ev.title = `Last posted schedule ended ${formatLongDate(item.staleThrough)}. No newer schedule is on the rec center page. Check the site or call to confirm.`;
      }
    } else if (item.isGym) {
      ev.classList.add('gym-event');
      if (item.staleThrough) {
        ev.title = `Last posted gymnasium schedule ended ${formatLongDate(item.staleThrough)}. No newer schedule is on the rec center page. Check the site or call to confirm.`;
      }
    } else {
      ev.style.background = gymColor;
    }
    ev.style.top = topPx + 'px';
    ev.style.height = heightPx + 'px';

    if (pos && pos.totalColumns > 1) {
      const colWidth = 100 / pos.totalColumns;
      ev.style.left = (pos.column * colWidth) + '%';
      ev.style.width = colWidth + '%';
      ev.style.right = 'auto';
    }

    if (item.cancelled) ev.classList.add('cancelled');

    const eventTitle = poolEventTitle(item);
    ev.innerHTML = `<div class="title">${eventTitle}</div><div class="meta">${item.start} - ${item.end}</div>`;
    if (!item.isPool && !item.isGym && item.studio) {
      ev.innerHTML += `<div class="studio">${item.studio}</div>`;
    }
    if (!item.isPool && !item.isGym && item.category) {
      ev.innerHTML += `<div class="category">${item.category}</div>`;
    }
    if (item.cancelled) {
      ev.innerHTML += `<div class="cancelled-label">CANCELLED</div>`;
    }
    if (item.classFull && !item.joinWaitlist && !item.cancelled) {
      ev.innerHTML += `<div class="class-full-label">Class Full</div>`;
    }

    if (!item.cancelled && !item.isPool && !item.isGym) {
      const actions = el('div', 'event-actions');
      const calLink = createGoogleCalendarLink(item, gymName);
      actions.innerHTML = `<a href="${calLink}" target="_blank" class="event-btn cal-btn" title="Add to Google Calendar">📅</a>`;
      if (item.requiresSignup && item.detailUrl) {
        const signUpBtn = el('button', 'event-btn signup-btn');
        signUpBtn.innerHTML = '🎟️';
        signUpBtn.title = item.joinWaitlist ? 'Join Waitlist' : 'Sign Up / Reserve';
        signUpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          showExternalLinkModal(item.className, gymName, item.joinWaitlist, currentScheduleDate(), item.detailUrl);
        });
        actions.appendChild(signUpBtn);
      }
      ev.appendChild(actions);
    }

    ev.addEventListener('click', (e) => {
      if (e.target.closest('.event-actions')) return;
      showEventModal(item, gymName);
    });
    ev.style.cursor = 'pointer';
    ev.dataset.className = item.className;
    grid.appendChild(ev);
  }

  function renderCalendar(parsed) {
    clearCalendar();
    // Clear time indicator tracking
    timeIndicatorElements = [];
    
    const gyms = parsed.gyms || [];
    if(!gyms.length) {
      calendarRoot.innerHTML = '<div style="padding:20px">No events found.</div>';
      return;
    }

    const staleBanner = buildStaleBanner(gyms);
    if (staleBanner) calendarRoot.appendChild(staleBanner);

    const startHour = parseInt(startHourSel.value, 10) || 5;
    const endHour = parseInt(endHourSel.value, 10) || 22;
    // Get hour height from CSS variable (responsive - 56px desktop, 48px mobile)
    const hourHeight = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--hour-height')) || 56;
    const totalHeight = (endHour - startHour) * hourHeight;

    // Get current sort type for display
    const sortType = distanceSortSel ? distanceSortSel.value : 'biking';

    // Create scroll container to sync time column and gym columns
    const scrollContainer = el('div', 'calendar-scroll');
    
    const timeCol = el('div', 'time-col');
    // Add empty header to match gym column headers
    const timeHeader = el('div', 'time-header');
    timeHeader.textContent = '';
    timeCol.appendChild(timeHeader);
    
    for(let h = startHour; h < endHour; h++) {
      const slot = el('div', 'time-slot');
      slot.textContent = (h%12||12) + (h<12?'am':'pm');
      timeCol.appendChild(slot);
    }

    const gymsWrapper = el('div', 'days-wrapper');

    // Each gym is a column
    gyms.forEach(gymData => {
      const gymName = gymData.gym;
      const gymColor = colorFor(gymName);
      const distanceInfo = getDistanceInfo(gymName);
      
      const col = el('div', 'day-column');
      col.dataset.gym = gymName;
      
      const hd = el('div', 'day-header');
      hd.style.background = gymColor;
      hd.style.color = '#fff';
      
      // Create header content with gym name and distance info
      const headerContent = el('div', 'header-content');
      const nameDiv = el('div', 'gym-name');
      nameDiv.textContent = gymName;
      headerContent.appendChild(nameDiv);
      
      // Add distance info based on sort type
      if (distanceInfo && sortType !== 'name') {
        const distDiv = el('div', 'gym-distance');
        let distText = '';
        let icon = '';
        
        switch(sortType) {
          case 'driving':
            icon = '🚗';
            distText = `${distanceInfo.driving_miles} mi, ${distanceInfo.driving_time}`;
            break;
          case 'biking':
            icon = '🚴';
            distText = `${distanceInfo.biking_miles} mi, ${distanceInfo.biking_time}`;
            break;
          case 'walking':
            icon = '🚶';
            distText = `${distanceInfo.walking_miles} mi, ${distanceInfo.walking_time}`;
            break;
        }
        
        distDiv.innerHTML = `${icon} ${distText}`;
        headerContent.appendChild(distDiv);
      }
      
      // Add directions button if we have address info
      const gymAddress = distanceInfo?.full_address || distanceInfo?.address || `${gymName} Recreation Center, Denver, CO`;
      if (gymAddress) {
        const directionsBtn = el('a', 'directions-btn');
        directionsBtn.href = createGoogleMapsDirectionsLink(gymAddress, sortType);
        directionsBtn.target = '_blank';
        directionsBtn.title = 'Get directions';
        directionsBtn.innerHTML = '📍';
        directionsBtn.addEventListener('click', (e) => e.stopPropagation());
        headerContent.appendChild(directionsBtn);
      }
      
      hd.appendChild(headerContent);
      hd.style.cursor = 'pointer';
      hd.addEventListener('click', () => {
        window.open(createGoogleMapsDirectionsLink(gymAddress, sortType), '_blank');
      });
      col.appendChild(hd);
      
      const grid = el('div', 'hour-grid');
      grid.style.height = totalHeight + 'px';
      grid.style.minHeight = totalHeight + 'px';

      const sortedItems = gymData.items.slice().sort((a, b) => timeToMinutes(a.start) - timeToMinutes(b.start));
      const classItems = sortedItems.filter(item => !item.isPool && !item.isGym);
      const gymItems = sortedItems.filter(item => item.isGym);
      const lapItems = sortedItems.filter(item => item.isPool && item.pool === 'lap');
      const leisureItems = sortedItems.filter(item => item.isPool && item.pool === 'leisure');

      const eventPositions = calculateEventColumns(classItems, startHour, endHour);
      classItems.forEach((item, idx) => {
        appendScheduleEvent(grid, item, gymName, gymColor, eventPositions[idx], startHour, endHour, hourHeight);
      });

      const columnBody = el('div', 'column-body');
      columnBody.style.height = totalHeight + 'px';
      columnBody.appendChild(grid);

      if (gymItems.length) {
        col.classList.add('has-gym');
        const rail = el('div', 'gym-rail');
        rail.style.height = totalHeight + 'px';
        rail.title = 'Gymnasium';
        const lane = el('div', 'gym-lane');
        const gymPositions = calculateEventColumns(gymItems, startHour, endHour);
        gymItems.forEach((item, idx) => {
          appendScheduleEvent(lane, item, gymName, gymColor, gymPositions[idx], startHour, endHour, hourHeight);
        });
        rail.appendChild(lane);
        columnBody.appendChild(rail);
      }

      if (lapItems.length || leisureItems.length) {
        col.classList.add('has-pools');
        const rail = el('div', 'pool-rail');
        rail.style.height = totalHeight + 'px';
        [
          ['lap', lapItems],
          ['leisure', leisureItems]
        ].forEach(([poolId, items]) => {
          if (!items.length) return;
          const lane = el('div', `pool-lane pool-lane-${poolId}`);
          items.forEach(item => {
            appendScheduleEvent(lane, item, gymName, gymColor, null, startHour, endHour, hourHeight);
          });
          rail.appendChild(lane);
        });
        columnBody.appendChild(rail);
      }

      col.appendChild(columnBody);
      
      // Add current time indicator to this gym's grid
      const isFirstGym = gymsWrapper.children.length === 0;
      addCurrentTimeIndicator(grid, startHour, endHour, hourHeight, isFirstGym);
      
      gymsWrapper.appendChild(col);
    });

    // Add time column and gyms wrapper to scroll container
    scrollContainer.appendChild(timeCol);
    scrollContainer.appendChild(gymsWrapper);
    calendarRoot.appendChild(scrollContainer);
  }

  function buildStaleBanner(gyms) {
    const groups = new Map();
    gyms.forEach(gymData => {
      (gymData.items || []).forEach(item => {
        if (!item.staleThrough) return;
        if (!groups.has(item.staleThrough)) groups.set(item.staleThrough, new Set());
        groups.get(item.staleThrough).add(item.gym);
      });
    });
    if (!groups.size) return null;
    const sentences = [...groups.entries()].map(([through, names]) => {
      const list = [...names];
      const who = list.length === 1
        ? list[0]
        : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
      const gymnasium = [...names].some(name => {
        const gymData = gyms.find(item => item.gym === name);
        return (gymData?.items || []).some(item => item.isGym && item.staleThrough === through);
      });
      const pool = [...names].some(name => {
        const gymData = gyms.find(item => item.gym === name);
        return (gymData?.items || []).some(item => item.isPool && item.staleThrough === through);
      });
      const what = [pool ? 'pool schedule' : '', gymnasium ? 'gymnasium schedule' : ''].filter(Boolean).join(' and ');
      return `${who} last posted a ${what || 'schedule'} through ${formatLongDate(through)}`;
    });
    const banner = el('div', 'pool-stale-banner');
    banner.textContent = `${sentences.join('. ')}. No newer schedule is on the rec center page, so these hours may be out of date. Check the site or call to confirm.`;
    return banner;
  }
  
  // Get class start as Date (for 72h check)
  function getClassStartDate(item, dateStr) {
    const iso = parseTimeToISO(item.start, dateStr);
    if (!iso) return null;
    const [y, m, d, rest] = [iso.slice(0, 4), iso.slice(4, 6), iso.slice(6, 8), iso.slice(9)];
    const [hh, mm] = [rest.slice(0, 2), rest.slice(2, 4)];
    return new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), parseInt(hh, 10), parseInt(mm, 10), 0);
  }

  // True if class starts more than 72 hours from now
  function isClassMoreThan72HoursAway(classStartDate) {
    if (!classStartDate || !(classStartDate instanceof Date) || isNaN(classStartDate.getTime())) return false;
    const now = new Date();
    const seventyTwoHoursFromNow = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    return classStartDate.getTime() > seventyTwoHoursFromNow.getTime();
  }

  // Google Calendar link for a "remind me when sign-up opens" event (72 hours = 3 days before, same time of day)
  // Use "3 days earlier" instead of subtracting 72h in ms so DST doesn't shift the hour (e.g. 8:30 stays 8:30).
  function createSignupReminderCalendarLink(item, gymName, dateStr) {
    const classStart = getClassStartDate(item, dateStr);
    if (!classStart) return '';
    const reminderTime = new Date(classStart.getFullYear(), classStart.getMonth(), classStart.getDate() - 3, classStart.getHours(), classStart.getMinutes(), 0);
    const endReminder = new Date(reminderTime.getTime() + 15 * 60 * 1000);
    const fmt = (d) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const h = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      return `${y}${m}${day}T${h}${min}00`;
    };
    const title = encodeURIComponent(`Sign up opens: ${item.className} @ ${gymName}`);
    const details = encodeURIComponent(`Denver Rec class sign-up opens 72 hours before class.\nClass: ${item.className}\n${item.start} - ${item.end}\n${gymName} Recreation Center.`);
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${fmt(reminderTime)}/${fmt(endReminder)}&details=${details}`;
  }

  // Create Google Calendar link for an event
  function createGoogleCalendarLink(item, gymName) {
    // Get current selected day's date
    const currentDay = weekManifest?.days?.[currentDayIndex];
    const dateStr = currentDay?.date || new Date().toISOString().split('T')[0];
    
    // Parse start and end times
    const startTime = parseTimeToISO(item.start, dateStr);
    const endTime = parseTimeToISO(item.end, dateStr);
    
    const title = encodeURIComponent(`${item.className} @ ${gymName}`);
    const detailLines = item.isPool
      ? [item.studio, item.note, item.seasonLabel ? `${item.seasonLabel} pool schedule` : ''].filter(Boolean)
      : item.isGym
        ? ['Gymnasium', item.note, item.seasonLabel ? `${item.seasonLabel} gymnasium schedule` : ''].filter(Boolean)
        : [`Class: ${item.className}`, `Studio: ${item.studio || 'N/A'}`, `Category: ${item.category || 'N/A'}`, `Instructor: ${item.instructor || 'N/A'}`];
    const details = encodeURIComponent(detailLines.join('\n'));
    const location = encodeURIComponent(`${gymName} Recreation Center, Denver, CO`);
    
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startTime}/${endTime}&details=${details}&location=${location}`;
  }
  
  // Parse time string to Google Calendar format (YYYYMMDDTHHMMSS)
  function parseTimeToISO(timeStr, dateStr) {
    const normalized = normalizeTimeString(timeStr);
    const m = normalized.match(/(\d{1,2}):(\d{2})(am|pm)/i);
    if (!m) return '';
    
    let hours = parseInt(m[1], 10);
    const mins = parseInt(m[2], 10);
    const ampm = m[3].toLowerCase();
    
    if (ampm === 'pm' && hours !== 12) hours += 12;
    if (ampm === 'am' && hours === 12) hours = 0;
    
    const [year, month, day] = dateStr.split('-');
    return `${year}${month}${day}T${String(hours).padStart(2, '0')}${String(mins).padStart(2, '0')}00`;
  }
  
  function currentScheduleDate() {
    return weekManifest?.days?.[currentDayIndex]?.date || '';
  }

  function formatWeekdayLong(iso) {
    if (!iso) return '';
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });
  }

  // Show confirmation modal before navigating to the ActiveNet activity page
  function showExternalLinkModal(className, gymName, isWaitlist, dateStr, destination) {
    if (!destination) return;
    // Remove existing modal if any
    const existingModal = qs('.event-modal-overlay');
    if (existingModal) existingModal.remove();
    
    const signUpLink = destination;
    const when = formatWeekdayLong(dateStr);
    const actionVerb = isWaitlist ? 'join the waitlist for' : 'sign up for';
    const buttonLabel = isWaitlist ? '✓ Continue to Join Waitlist' : '✓ Continue to Sign Up';
    
    const overlay = el('div', 'event-modal-overlay');
    const modal = el('div', 'event-modal external-link-modal');
    
    modal.innerHTML = `
      <button class="modal-close" title="Close">&times;</button>
      <div class="external-link-icon">🔗</div>
      <h2 class="modal-title">Leaving This Site</h2>
      <div class="external-link-message">
        <p>You are about to leave the Denver Recreation Center Calendar to ${actionVerb}:</p>
        <div class="external-link-class">
          <strong>${className}</strong>
          <span>at ${gymName}${when ? ` on ${when}` : ''}</span>
        </div>
        <p class="external-link-url">Denver's activity page will open:</p>
        <code class="external-link-destination">${signUpLink}</code>
        <p class="external-link-note">Registration is on Denver Parks & Recreation's ActiveNet site. Drop-in fitness classes no longer take an online reservation.</p>
      </div>
      <div class="modal-actions">
        <button class="modal-btn primary continue-btn">${buttonLabel}</button>
        <button class="modal-btn secondary cancel-btn">Cancel</button>
      </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    // Continue button - open link then close modal
    modal.querySelector('.continue-btn').addEventListener('click', () => {
      window.open(signUpLink, '_blank');
      overlay.remove();
    });
    
    // Close handlers
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    modal.querySelector('.modal-close').addEventListener('click', () => overlay.remove());
    modal.querySelector('.cancel-btn').addEventListener('click', () => overlay.remove());
    document.addEventListener('keydown', function escHandler(e) {
      if (e.key === 'Escape') {
        overlay.remove();
        document.removeEventListener('keydown', escHandler);
      }
    });
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showEventModal(item, gymName) {
    // Remove existing modal if any
    const existingModal = qs('.event-modal-overlay');
    if (existingModal) existingModal.remove();
    
    const currentDay = weekManifest?.days?.[currentDayIndex];
    const dateStr = currentDay?.date || new Date().toISOString().split('T')[0];
    const dateDisplay = currentDay?.display_date || 'Today';
    
    const classStartDate = getClassStartDate(item, dateStr);
    const showSignupReminder = !item.cancelled && item.requiresSignup && isClassMoreThan72HoursAway(classStartDate);
    const reminderCalLink = showSignupReminder ? createSignupReminderCalendarLink(item, gymName, dateStr) : '';
    
    const overlay = el('div', 'event-modal-overlay');
    const modal = el('div', 'event-modal');
    
    const calLink = createGoogleCalendarLink(item, gymName);
    const signUpLink = (item.isPool || item.isGym) && item.scheduleUrl
      ? item.scheduleUrl
      : (item.detailUrl || '');
    const externalLabel = item.isPool ? 'View pool schedule' : item.isGym ? 'View gym schedule' : 'See activity';
    
    const description = escapeHtml(item.isGym ? (item.note || '') : (item.description || getClassDescription(item.className)));
    const shownTitle = poolEventTitle(item);
    const poolNote = item.isPool && item.note ? item.note : '';
    const staleNote = item.isPool && item.staleThrough
      ? `These hours are from the schedule that ended ${formatLongDate(item.staleThrough)}. No newer schedule is posted on the rec center page. Check the site or call to confirm before you go.`
      : '';
    const seasonNote = item.isPool && item.seasonLabel
      ? `${item.seasonLabel} schedule from the ${gymName} rec center page. Subject to change.`
      : item.isGym && item.seasonLabel
        ? `${item.seasonLabel} gymnasium schedule from the ${gymName} rec center page. Subject to change.`
        : '';
    
    modal.innerHTML = `
      <button class="modal-close" title="Close">&times;</button>
      <h2 class="modal-title">${shownTitle}</h2>
      <div class="modal-date">${dateDisplay}</div>
      <div class="modal-time">${item.start} - ${item.end}</div>
      <div class="modal-details">
        <div class="modal-row"><span class="modal-label">Location:</span> ${gymName}</div>
        <div class="modal-row"><span class="modal-label">${item.isPool ? 'Pool:' : 'Studio:'}</span> ${item.studio || 'N/A'}</div>
        ${item.isPool || item.isGym ? '' : `<div class="modal-row"><span class="modal-label">Category:</span> ${item.category || 'N/A'}</div>`}
        ${item.isPool || item.isGym ? '' : `<div class="modal-row"><span class="modal-label">Instructor:</span> ${item.instructor || 'N/A'}</div>`}
      </div>
      ${item.cancelled ? `<div class="modal-cancelled">⚠️ ${item.closureReason || 'This class has been CANCELLED'}</div>` : ''}
      ${description ? `
        <div class="modal-description-text">
          <strong>Description:</strong>
          <p>${description}</p>
        </div>
      ` : item.isPool || item.isGym ? '' : `
        <div class="modal-description">
          <p><em>No description available.</em></p>
        </div>
      `}
      ${staleNote ? `<div class="modal-signup-reminder-note">${staleNote}</div>` : ''}
      ${poolNote ? `<div class="modal-description-text"><strong>Schedule note:</strong><p>${poolNote}</p></div>` : ''}
      ${seasonNote ? `<div class="modal-signup-reminder-note">${seasonNote}</div>` : ''}
      ${showSignupReminder ? '<div class="modal-signup-reminder-note">Sign-up opens at the same time as class start, 72 hours (3 days) earlier. Add a calendar reminder for that time to get notified when it opens.</div>' : ''}
      ${item.classFull && !item.joinWaitlist ? '<div class="modal-class-full">This class is full. Sign Up / Reserve is not available.</div>' : ''}
      <div class="modal-actions">
        ${!item.cancelled ? `
          ${showSignupReminder && reminderCalLink ? `<a href="${reminderCalLink}" target="_blank" class="modal-btn secondary reminder-cal-btn">🔔 Add reminder for when sign-up opens</a>` : ''}
          <a href="${calLink}" target="_blank" class="modal-btn primary">📅 Add to Calendar</a>
          ${item.requiresSignup && item.detailUrl && !showSignupReminder && (!item.classFull || item.joinWaitlist) ? `<button class="modal-btn secondary signup-external-btn">${item.joinWaitlist ? '🎟️ Join Waitlist' : '🎟️ Sign Up / Reserve'}</button>` : ''}
          ${signUpLink ? `<a href="${signUpLink}" target="_blank" class="modal-btn tertiary">${externalLabel}</a>` : ''}
        ` : `
          ${signUpLink ? `<a href="${signUpLink}" target="_blank" class="modal-btn secondary">${item.isPool ? 'View pool schedule' : item.isGym ? 'View gym schedule' : 'View activity'}</a>` : ''}
        `}
      </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    // Add click handler for sign up / waitlist button to show external link modal
    const signupBtn = modal.querySelector('.signup-external-btn');
    if (signupBtn) {
      signupBtn.addEventListener('click', () => {
        overlay.remove();
        showExternalLinkModal(item.className, gymName, item.joinWaitlist, dateStr, item.detailUrl);
      });
    }
    
    // Handle external links - open in new tab then close modal
    modal.querySelectorAll('a[target="_blank"]').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.open(link.href, '_blank');
        // Small delay before closing to ensure the new tab opens
        setTimeout(() => overlay.remove(), 100);
      });
    });
    
    // Close handlers
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
    modal.querySelector('.modal-close').addEventListener('click', () => overlay.remove());
    document.addEventListener('keydown', function escHandler(e) {
      if (e.key === 'Escape') {
        overlay.remove();
        document.removeEventListener('keydown', escHandler);
      }
    });
  }

  // Track the user-selected time (null = use current time)
  let userSelectedMinutes = null;
  let timeIndicatorElements = [];
  let currentHourHeight = 56;
  let currentStartHour = 5;
  let currentEndHour = 22;

  // Add current time indicator line to a grid
  function addCurrentTimeIndicator(grid, startHour, endHour, hourHeight, isFirst = false) {
    // Store these for drag calculations
    currentHourHeight = hourHeight;
    currentStartHour = startHour;
    currentEndHour = endHour;
    
    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();
    let displayMins = userSelectedMinutes !== null ? userSelectedMinutes : currentMins;
    
    // Clamp displayMins to visible range (with small buffer)
    const minMins = startHour * 60;
    const maxMins = endHour * 60;
    displayMins = Math.max(minMins, Math.min(maxMins, displayMins));
    
    // If user selected time is out of range, update it to be in range
    if (userSelectedMinutes !== null) {
      userSelectedMinutes = displayMins;
    }
    
    const topPx = (displayMins - startHour * 60) / 60 * hourHeight;
    
    // Add indicator line to the grid
    const timeLine = el('div', 'current-time-line');
    timeLine.style.top = topPx + 'px';
    
    // Track all time lines for synchronized updates
    timeIndicatorElements.push(timeLine);
    
    // Add draggable dot only on the first column
    if (isFirst) {
      const timeDot = el('div', 'time-dot');
      timeDot.setAttribute('draggable', 'false'); // We'll use mouse events instead
      
      // Add time label
      const timeLabel = el('div', 'time-label');
      timeLabel.textContent = formatMinutesToTime(displayMins);
      timeDot.appendChild(timeLabel);
      
      // Add reset button (only shows when user has moved the line)
      if (userSelectedMinutes !== null) {
        const resetBtn = el('div', 'time-reset');
        resetBtn.textContent = '↺';
        resetBtn.title = 'Reset to current time';
        resetBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          userSelectedMinutes = null;
          applyFilters(); // Use applyFilters instead of renderCalendar to preserve data
        });
        timeDot.appendChild(resetBtn);
      }
      
      timeLine.appendChild(timeDot);
      
      // Make the dot draggable
      setupDragHandler(timeDot, grid);
    }
    
    grid.appendChild(timeLine);
  }
  
  // Format minutes to readable time (e.g., 480 -> "8:00 AM")
  function formatMinutesToTime(totalMins) {
    let hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const ampm = hours >= 12 ? 'PM' : 'AM';
    if (hours > 12) hours -= 12;
    if (hours === 0) hours = 12;
    return `${hours}:${String(mins).padStart(2, '0')} ${ampm}`;
  }
  
  // Setup drag handling for the time indicator dot
  function setupDragHandler(dot, grid) {
    let isDragging = false;
    let startY = 0;
    let startTop = 0;
    let lastValidTop = 0;
    
    const onMouseDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      isDragging = true;
      startY = e.clientY || e.touches?.[0]?.clientY || 0;
      const timeLine = dot.parentElement;
      startTop = parseFloat(timeLine.style.top) || 0;
      lastValidTop = startTop;
      
      document.body.style.userSelect = 'none';
      dot.classList.add('dragging');
    };
    
    const onMouseMove = (e) => {
      if (!isDragging) return;
      e.preventDefault();
      
      const clientY = e.clientY || e.touches?.[0]?.clientY || 0;
      const deltaY = clientY - startY;
      let newTop = startTop + deltaY;
      
      // Clamp to valid range (with a small buffer to prevent edge issues)
      const minTop = 0;
      const maxTop = (currentEndHour - currentStartHour) * currentHourHeight - 2;
      newTop = Math.max(minTop, Math.min(maxTop, newTop));
      lastValidTop = newTop;
      
      // Update all time lines
      timeIndicatorElements.forEach(line => {
        line.style.top = newTop + 'px';
      });
      
      // Calculate and display the time
      const newMins = Math.round((newTop / currentHourHeight) * 60 + currentStartHour * 60);
      const timeLabel = dot.querySelector('.time-label');
      if (timeLabel) {
        timeLabel.textContent = formatMinutesToTime(newMins);
      }
      
      // Update userSelectedMinutes in real-time (don't wait for mouseup)
      userSelectedMinutes = newMins;
    };
    
    const onMouseUp = (e) => {
      if (!isDragging) return;
      isDragging = false;
      
      document.body.style.userSelect = '';
      dot.classList.remove('dragging');
      
      // Use the last valid position
      userSelectedMinutes = Math.round((lastValidTop / currentHourHeight) * 60 + currentStartHour * 60);
      
      // Clamp userSelectedMinutes to valid range
      const minMins = currentStartHour * 60;
      const maxMins = currentEndHour * 60;
      userSelectedMinutes = Math.max(minMins, Math.min(maxMins, userSelectedMinutes));
      
      // Show reset button by adding it dynamically instead of full re-render
      if (!dot.querySelector('.time-reset')) {
        const resetBtn = document.createElement('div');
        resetBtn.className = 'time-reset';
        resetBtn.textContent = '↺';
        resetBtn.title = 'Reset to current time';
        resetBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          userSelectedMinutes = null;
          applyFilters(); // Use applyFilters instead of renderCalendar to preserve data
        });
        dot.appendChild(resetBtn);
      }
    };
    
    // Mouse events
    dot.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    
    // Touch events for mobile
    dot.addEventListener('touchstart', onMouseDown, { passive: false });
    document.addEventListener('touchmove', onMouseMove, { passive: false });
    document.addEventListener('touchend', onMouseUp);
  }

  // Track selected filters
  let selectedGyms = [];
  let selectedClasses = []; // Empty = show all classes
  let hideCancelled = true;
  let hideNonClasses = true; // Hide non-class activities like "Pool Closed", "Gym Closed"
  let showLapPool = localStorage.getItem('swimcal_pool_lap') !== '0';
  let showLeisurePool = localStorage.getItem('swimcal_pool_leisure') !== '0';
  let showGymnasium = localStorage.getItem('swimcal_gymnasium') !== '0';
  let filtersInitialized = false;
  
  // List of non-class activities (not actual classes/activities)
  const NON_CLASSES = ['Pool Closed', 'Gym Closed'];

  function setupFilters() {
    if (filtersInitialized) {
      // Just update the dropdowns with new data
      updateDropdown('gym', allGyms, Infinity);
      updateDropdown('class', allClasses, Infinity);
      return;
    }
    
    const searchInput = qs('#search-text');
    const resetGymBtn = qs('#reset-gym-filter');
    const resetClassBtn = qs('#reset-class-filter');
    const resetSearchBtn = qs('#reset-search');
    const hideCancelledCheckbox = qs('#hide-cancelled');
    const hideNonClassesCheckbox = qs('#hide-non-classes');
    const showLapPoolButton = qs('#show-lap-pool');
    const showLeisurePoolButton = qs('#show-leisure-pool');
    const showGymnasiumButton = qs('#show-gymnasium');
    const syncSectionButton = (button, on) => {
      if (!button) return;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    syncSectionButton(showLapPoolButton, showLapPool);
    syncSectionButton(showLeisurePoolButton, showLeisurePool);
    syncSectionButton(showGymnasiumButton, showGymnasium);

    // Setup gym dropdown (no limit now since we use distance sorting)
    setupDropdown('gym', allGyms, Infinity);
    
    // Setup class dropdown (no limit)
    setupDropdown('class', allClasses, Infinity);

    const syncSearchClear = () => {
      resetSearchBtn.hidden = searchInput.value.trim() === '';
    };
    searchInput.addEventListener('input', () => {
      syncSearchClear();
      applyFilters();
    });
    syncSearchClear();
    
    // Hide cancelled checkbox
    hideCancelledCheckbox.addEventListener('change', () => {
      hideCancelled = hideCancelledCheckbox.checked;
      applyFilters();
    });
    
    // Hide non-classes checkbox
    hideNonClassesCheckbox.addEventListener('change', () => {
      hideNonClasses = hideNonClassesCheckbox.checked;
      applyFilters();
    });

    if (showLapPoolButton) {
      showLapPoolButton.addEventListener('click', () => {
        showLapPool = !showLapPool;
        localStorage.setItem('swimcal_pool_lap', showLapPool ? '1' : '0');
        syncSectionButton(showLapPoolButton, showLapPool);
        applyFilters();
      });
    }
    if (showLeisurePoolButton) {
      showLeisurePoolButton.addEventListener('click', () => {
        showLeisurePool = !showLeisurePool;
        localStorage.setItem('swimcal_pool_leisure', showLeisurePool ? '1' : '0');
        syncSectionButton(showLeisurePoolButton, showLeisurePool);
        applyFilters();
      });
    }
    if (showGymnasiumButton) {
      showGymnasiumButton.addEventListener('click', () => {
        showGymnasium = !showGymnasium;
        localStorage.setItem('swimcal_gymnasium', showGymnasium ? '1' : '0');
        syncSectionButton(showGymnasiumButton, showGymnasium);
        applyFilters();
      });
    }
    
    // Distance sort change
    if (distanceSortSel) {
      distanceSortSel.addEventListener('change', applyFilters);
    }
    
    // Gym limit change
    if (gymLimitSel) {
      gymLimitSel.addEventListener('change', applyFilters);
    }
    
    resetGymBtn.addEventListener('click', () => {
      selectedGyms = [];
      updateDropdown('gym', allGyms, Infinity);
      applyFilters();
    });
    
    resetClassBtn.addEventListener('click', () => {
      selectedClasses = [];
      updateDropdown('class', allClasses, Infinity);
      applyFilters();
    });
    
    resetSearchBtn.addEventListener('click', () => {
      searchInput.value = '';
      resetSearchBtn.hidden = true;
      applyFilters();
    });

    // Re-render on time range change
    startHourSel.addEventListener('change', applyFilters);
    endHourSel.addEventListener('change', applyFilters);
    
    // Close dropdowns when clicking outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dropdown-container')) {
        qsa('.dropdown-menu').forEach(menu => menu.classList.remove('open'));
      }
    });
    
    filtersInitialized = true;
  }

  function setupDropdown(type, items, maxItems) {
    const toggle = qs(`#${type}-dropdown-toggle`);
    const menu = qs(`#${type}-dropdown-menu`);
    
    // Toggle dropdown
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      // Close other dropdowns
      qsa('.dropdown-menu').forEach(m => {
        if (m !== menu) m.classList.remove('open');
      });
      menu.classList.toggle('open');
    });
    
    updateDropdown(type, items, maxItems);
  }

  function updateDropdown(type, items, maxItems) {
    const menu = qs(`#${type}-dropdown-menu`);
    const countEl = qs(`#${type}-count`);
    const selected = type === 'gym' ? selectedGyms : selectedClasses;
    
    menu.innerHTML = '';
    
    // Add "Select All" option for class dropdown
    if (type === 'class') {
      const selectAllDiv = el('div', 'dropdown-item select-all-item');
      const allSelected = selected.length === items.length && items.length > 0;
      
      const selectAllCheckbox = document.createElement('input');
      selectAllCheckbox.type = 'checkbox';
      selectAllCheckbox.checked = allSelected;
      
      const selectAllLabel = document.createElement('span');
      selectAllLabel.textContent = 'Select All';
      selectAllLabel.style.fontWeight = 'bold';
      
      selectAllDiv.appendChild(selectAllCheckbox);
      selectAllDiv.appendChild(selectAllLabel);
      
      selectAllDiv.addEventListener('click', (e) => {
        e.stopPropagation();
        if (allSelected) {
          // Deselect all
          selectedClasses = [];
        } else {
          // Select all
          selectedClasses = [...items];
        }
        updateDropdown(type, items, maxItems);
        applyFilters();
      });
      
      menu.appendChild(selectAllDiv);
      
      // Add separator
      const separator = el('div', 'dropdown-separator');
      menu.appendChild(separator);
    }
    
    items.forEach(item => {
      const div = el('div', 'dropdown-item');
      const isChecked = selected.includes(item);
      const isDisabled = !isChecked && selected.length >= maxItems;
      
      if (isDisabled) div.classList.add('disabled');
      
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = isChecked;
      checkbox.disabled = isDisabled;
      
      const label = document.createElement('span');
      label.textContent = item;
      
      div.appendChild(checkbox);
      div.appendChild(label);
      
      div.addEventListener('click', (e) => {
        if (isDisabled && !isChecked) return;
        e.stopPropagation();
        
        if (type === 'gym') {
          if (selectedGyms.includes(item)) {
            selectedGyms = selectedGyms.filter(g => g !== item);
          } else if (selectedGyms.length < maxItems) {
            selectedGyms.push(item);
          }
        } else {
          if (selectedClasses.includes(item)) {
            selectedClasses = selectedClasses.filter(c => c !== item);
          } else if (selectedClasses.length < maxItems) {
            selectedClasses.push(item);
          }
        }
        
        updateDropdown(type, items, maxItems);
        applyFilters();
      });
      
      menu.appendChild(div);
    });
    
    // Update count badge and the inline clear button
    countEl.textContent = selected.length > 0 ? selected.length : '';
    const clearBtn = qs(`#reset-${type}-filter`);
    if (clearBtn) clearBtn.hidden = selected.length === 0;
  }

  function applyFilters() {
    const searchInput = qs('#search-text');
    const searchQuery = searchInput.value.trim().toLowerCase();
    
    // Filter the data
    let filtered = allData;
    
    // Filter out cancelled events if checkbox is checked
    if (hideCancelled) {
      filtered = filtered.filter(d => !d.cancelled);
    }
    
    // Filter out non-class activities if checkbox is checked
    if (hideNonClasses) {
      filtered = filtered.filter(d => !NON_CLASSES.includes(d.className));
    }

    if (!showLapPool) {
      filtered = filtered.filter(d => d.pool !== 'lap');
    }
    if (!showLeisurePool) {
      filtered = filtered.filter(d => d.pool !== 'leisure');
    }
    if (!showGymnasium) {
      filtered = filtered.filter(d => !d.isGym);
    }
    
    // If specific gyms are manually selected, use those
    // Otherwise, we'll apply the limit in groupDataByGym
    if (selectedGyms.length > 0) {
      filtered = filtered.filter(d => selectedGyms.includes(d.gym));
    }
    
    if (selectedClasses.length > 0) {
      filtered = filtered.filter(d => d.isPool || d.isGym || selectedClasses.includes(d.className));
    }
    
    if (searchQuery) {
      filtered = filtered.filter(d => 
        d.gym.toLowerCase().includes(searchQuery) ||
        d.className.toLowerCase().includes(searchQuery) ||
        d.category.toLowerCase().includes(searchQuery)
      );
    }
    
    // Re-render with filtered data
    // Pass whether gyms were manually selected (to skip limit if so)
    const parsed = groupDataByGym(filtered, selectedGyms.length > 0);
    renderCalendar(parsed);
    status(`Showing ${filtered.length} events`);
  }

  function status(msg) {
    if(statusEl) statusEl.textContent = msg;
  }

  // Day selector functionality
  function renderDayTabs() {
    if (!weekManifest || !weekManifest.days) return;
    
    dayTabsEl.innerHTML = '';
    
    // Get month name from currently selected day (not first day)
    const selectedDay = weekManifest.days[currentDayIndex] || weekManifest.days[0];
    if (selectedDay) {
      const dateParts = selectedDay.display_date.split(' ');
      weekHeaderEl.textContent = dateParts[1]; // Month name
    }
    
    weekManifest.days.forEach((day, index) => {
      const tab = el('div', 'day-tab');
      if (index === currentDayIndex) {
        tab.classList.add('active');
      }
      
      // Parse day info
      const dayName = day.day_name.substring(0, 3); // Mon, Tue, etc.
      const dateParts = day.date.split('-');
      const dayNum = parseInt(dateParts[2], 10);
      
      tab.innerHTML = `
        <div class="day-name">${dayName}</div>
        <div class="day-num">${dayNum}</div>
      `;
      
      tab.addEventListener('click', async () => {
        currentDayIndex = index;
        await loadDayData(day.file);
        renderDayTabs(); // This will update the month header
        updateWeekNavButtons();
      });
      
      dayTabsEl.appendChild(tab);
    });
  }

  function fetchData(url) {
    return fetch(url, { cache: 'no-store' });
  }

  async function loadDayData(filename) {
    status('Loading data...');
    try {
      const response = await fetchData(`data/${filename}`);
      if (!response.ok) {
        throw new Error(`Failed to load ${filename}`);
      }
      const dayData = await response.json();
      parseJsonSchedule(dayData);
      setupFilters();
      applyFilters();
    } catch(e) {
      status('Error: ' + e.message);
      console.error(e);
    }
  }

  async function loadMasterManifest() {
    try {
      const response = await fetchData('data/master_manifest.json');
      if (response.ok) {
        masterManifest = await response.json();
        currentWeekIndex = weekIndexForDenverToday();
        
        updateWeekNavButtons();
        return true;
      }
    } catch(e) {
      console.log('No master manifest found, using single week mode');
    }
    return false;
  }
  
  function updateWeekNavButtons() {
    if (!weekManifest || !weekManifest.days) {
      prevWeekBtn.disabled = true;
      nextWeekBtn.disabled = true;
      prevWeekBtn.style.opacity = '0.3';
      nextWeekBtn.style.opacity = '0.3';
      return;
    }
    const currentDate = weekManifest.days[currentDayIndex]?.date;
    if (!currentDate) {
      prevWeekBtn.disabled = true;
      nextWeekBtn.disabled = true;
      prevWeekBtn.style.opacity = '0.3';
      nextWeekBtn.style.opacity = '0.3';
      return;
    }
    // Can go prev if not first day of week, or if previous date exists in another week
    const canGoPrev = currentDayIndex > 0 || findWeekIndexForDate(addDaysToDate(currentDate, -1)) !== -1;
    // Can go next if not last day of week, or if next date exists in another week
    const canGoNext = currentDayIndex < weekManifest.days.length - 1 || findWeekIndexForDate(addDaysToDate(currentDate, 1)) !== -1;
    prevWeekBtn.disabled = !canGoPrev;
    nextWeekBtn.disabled = !canGoNext;
    prevWeekBtn.style.opacity = prevWeekBtn.disabled ? '0.3' : '1';
    nextWeekBtn.style.opacity = nextWeekBtn.disabled ? '0.3' : '1';
  }
  
  async function loadWeekByIndex(index, targetDateStr = null) {
    if (!masterManifest || index < 0 || index >= masterManifest.weeks.length) return;
    
    currentWeekIndex = index;
    const weekInfo = masterManifest.weeks[index];
    
    status(`Loading ${weekInfo.display_range}...`);
    
    try {
      const response = await fetchData(`data/${weekInfo.file}`);
      if (!response.ok) {
        throw new Error(`Failed to load ${weekInfo.file}`);
      }
      weekManifest = await response.json();
      
      // Use the requested date, otherwise Denver's today. Never fall back to the first
      // day of an older week when today is later than that week.
      const preferredDate = targetDateStr || denverTodayStr();
      currentDayIndex = dayIndexForDate(weekManifest.days, preferredDate);
      
      renderDayTabs();
      updateWeekNavButtons();
      updateDataAsOf();
      
      if (weekManifest.days.length > 0) {
        await loadDayData(weekManifest.days[currentDayIndex].file);
      }
    } catch(e) {
      status('Error: ' + e.message);
      console.error(e);
    }
  }

  async function loadWeekManifest() {
    status('Loading schedule...');
    try {
      // Try to load master manifest first for multi-week support
      const hasMaster = await loadMasterManifest();
      
      if (hasMaster && masterManifest.weeks.length > 0) {
        // Load the current week from master manifest
        await loadWeekByIndex(currentWeekIndex);
      } else {
        // Fallback to single week_manifest.json
        const response = await fetchData('data/week_manifest.json');
        if (!response.ok) {
          throw new Error('Failed to load week_manifest.json');
        }
        weekManifest = await response.json();
        
        currentDayIndex = dayIndexForDate(weekManifest.days, denverTodayStr());
        
        renderDayTabs();
        updateWeekNavButtons();
        updateDataAsOf();
        
        // Load the first (or today's) day
        if (weekManifest.days.length > 0) {
          await loadDayData(weekManifest.days[currentDayIndex].file);
        }
      }
    } catch(e) {
      status('Error: ' + e.message);
      console.error(e);
    }
  }

  // Update footer "data as of" note when we have manifest with last_scraped or generated
  function updateDataAsOf() {
    const el = qs('#data-as-of');
    if (!el) return;
    const iso = (masterManifest && masterManifest.generated) || (weekManifest && (weekManifest.generated || (weekManifest.last_scraped && weekManifest.last_scraped.includes('T') ? weekManifest.last_scraped : null)));
    const dateOnly = (weekManifest && weekManifest.last_scraped) ? weekManifest.last_scraped.slice(0, 10) : (iso && iso.slice(0, 10));
    const dateStr = dateOnly || (iso && iso.slice(0, 10));
    if (!dateStr) {
      el.textContent = '';
      el.style.display = 'none';
      return;
    }
    const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    let displayDate = '';
    if (iso && iso.length >= 16) {
      // Scraper runs on GitHub Actions (UTC); timestamps have no Z, so treat as UTC so display is correct in user's local time
      const isoForParse = /Z|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : iso.replace(/\.\d+$/, '').slice(0, 19) + 'Z';
      const d = new Date(isoForParse);
      if (!isNaN(d.getTime())) {
        const h = d.getHours();
        const min = d.getMinutes();
        const ampm = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        const tzParts = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(d);
        const tz = tzParts.find(p => p.type === 'timeZoneName')?.value || '';
        const timeStr = tz ? `${h12}:${String(min).padStart(2, '0')} ${ampm} ${tz}` : `${h12}:${String(min).padStart(2, '0')} ${ampm}`;
        displayDate = `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${timeStr}`;
      }
    }
    if (!displayDate) {
      const [y, m, day] = dateStr.split('-');
      displayDate = `${months[parseInt(m, 10) - 1]} ${parseInt(day, 10)}, ${y}`;
    }
    el.textContent = `Schedule data as of ${displayDate}. Classes come from each rec center's ActiveNet calendar.`;
    el.style.display = 'block';
  }

  // Add days to a date string (YYYY-MM-DD)
  function addDaysToDate(dateStr, days) {
    const d = new Date(dateStr + 'T12:00:00');
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  // Denver's calendar date. The rec centers follow this, not the viewer's timezone.
  function denverTodayStr() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Denver',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  }

  // Latest saved week that includes this date. Scrapes overlap, and the later
  // window is the one written most recently.
  function bestWeekIndexForDate(dateStr) {
    if (!masterManifest || !masterManifest.weeks || !dateStr) return -1;
    let best = -1;
    for (let i = 0; i < masterManifest.weeks.length; i++) {
      const week = masterManifest.weeks[i];
      if (dateStr >= week.week_start && dateStr <= week.week_end) {
        if (best === -1 || week.week_start > masterManifest.weeks[best].week_start) best = i;
      }
    }
    return best;
  }

  function weekIndexForDenverToday() {
    const todayWeek = bestWeekIndexForDate(denverTodayStr());
    if (todayWeek !== -1) return todayWeek;
    if (masterManifest && masterManifest.weeks && masterManifest.weeks.length) {
      return masterManifest.weeks.length - 1;
    }
    return 0;
  }

  function dayIndexForDate(days, dateStr) {
    if (!days || !days.length) return 0;
    const exact = days.findIndex(d => d.date === dateStr);
    if (exact !== -1) return exact;
    let closest = 0;
    for (let i = 0; i < days.length; i++) {
      if (days[i].date <= dateStr) closest = i;
    }
    return closest;
  }

  // Find which week index in master manifest contains this date
  function findWeekIndexForDate(dateStr) {
    return bestWeekIndexForDate(dateStr);
  }

  // Navigate to a specific date (loads the week and selects that day)
  async function navigateToDate(dateStr) {
    if (!weekManifest || !weekManifest.days) return;
    const weekIdx = findWeekIndexForDate(dateStr);
    if (weekIdx === -1) return; // Date not in any loaded week
    if (weekIdx !== currentWeekIndex) {
      await loadWeekByIndex(weekIdx, dateStr);  // Pass target date so we select WED 4, not today
    } else {
      // Same week - just switch to that day
      const dayIdx = weekManifest.days.findIndex(d => d.date === dateStr);
      if (dayIdx !== -1 && dayIdx !== currentDayIndex) {
        currentDayIndex = dayIdx;
        await loadDayData(weekManifest.days[dayIdx].file);
        renderDayTabs();
        updateWeekNavButtons();
      }
    }
  }

  // Day navigation - arrows move by calendar day (wrapping across weeks when needed)
  prevWeekBtn.addEventListener('click', async () => {
    if (!weekManifest || !weekManifest.days) return;
    const currentDate = weekManifest.days[currentDayIndex]?.date;
    if (!currentDate) return;
    if (currentDayIndex > 0) {
      // Previous day is in same week
      currentDayIndex--;
      await loadDayData(weekManifest.days[currentDayIndex].file);
      renderDayTabs();
    } else {
      // Need to go to previous week's last day
      const prevDate = addDaysToDate(currentDate, -1);
      await navigateToDate(prevDate);
    }
    updateWeekNavButtons();
  });
  
  nextWeekBtn.addEventListener('click', async () => {
    if (!weekManifest || !weekManifest.days) return;
    const currentDate = weekManifest.days[currentDayIndex]?.date;
    if (!currentDate) return;
    if (currentDayIndex < weekManifest.days.length - 1) {
      // Next day is in same week
      currentDayIndex++;
      await loadDayData(weekManifest.days[currentDayIndex].file);
      renderDayTabs();
    } else {
      // Need to go to next week's first day (the chronologically next day)
      const nextDate = addDaysToDate(currentDate, 1);
      await navigateToDate(nextDate);
    }
    updateWeekNavButtons();
  });

  // Initial load
  async function init() {
    await loadDistancesData();
    await loadClassDescriptions();
    await loadPoolSchedules();
    await loadGymSchedules();
    await loadWeekManifest();
  }
  
  init();

})();
