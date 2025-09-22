(() => {
  // ------------------------------
  // Global Variables & Cache Setup
  // ------------------------------
  const PROCESSED_MARKER = 'data-ghu-processed';
  const CACHE_KEY = "githubDisplayNameCache";
  const displayNames = {};    // username => fetched display name
  const elementsByUsername = {}; // username => array of update callbacks

  // Helper: Get the cache from chrome.storage.local.
  function getCache() {
    return new Promise((resolve) => {
      chrome.storage.local.get([CACHE_KEY], (result) => {
        resolve(result[CACHE_KEY] || {});
      });
    });
  }

  // Register an update callback for an element associated with a username.
  // When we have the display name, the callback will be invoked.
  function registerElement(username, updateCallback) {
    if (!elementsByUsername[username]) {
      elementsByUsername[username] = [];
    }
    elementsByUsername[username].push(updateCallback);
  }

  /**
   * Call all registered callbacks for a username once, then clear them out.
   */
  function updateElements(username) {
    const callbacks = elementsByUsername[username];
    if (!callbacks) return;

    const name = displayNames[username] || username;
    // Ensure we only run each callback a single time
    delete elementsByUsername[username];

    callbacks.forEach((cb) => {
      try {
        cb(name);
      } catch (e) {
        console.error("Error updating element for @" + username, e);
      }
    });
  }

  /**
   * Walk all text nodes under `element`, replace @username or username tokens
   * with the displayName—but skip any node that already contains the full displayName.
   */
  function updateTextNodes(element, username, displayName) {
    // Escape special regex chars in the username
    const escapedUsername = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Match standalone @username or username (doesn't run inside other words)
    const regex = new RegExp(`(?<!\\w)@?${escapedUsername}(?!\\w)`, "g");

    const walker = document.createTreeWalker(
      element,
      NodeFilter.SHOW_TEXT,
      null,
      false
    );
    let node;
    let changed = false;
    while ((node = walker.nextNode())) {
      // If we've already inserted the full displayName here, skip it
      if (node.textContent.includes(displayName)) {
        // If the display name is already present, we assume it's fully correct.
        // This is simpler and might be more robust for cases like TBBle.
        // However, this means if a username token still exists that *should* be replaced,
        // and the displayName is also part of another text node, it might be skipped.
        // The PROCESSED_MARKER should ideally prevent re-entry for the whole element.
        // This change makes updateTextNodes itself more idempotent if called multiple times
        // on the same text that already contains the final display name.
        continue;
      }

      const updated = node.textContent.replace(regex, (match) =>
        match.startsWith("@") ? `@${displayName}` : displayName
      );
      if (updated !== node.textContent) {
        node.textContent = updated;
        changed = true;
      }
    }
    return changed;
  }

  // ------------------------------
  // Fetching & Caching Display Names
  // ------------------------------
  async function fetchDisplayName(username) {
    // Only look up in cache if not already present in displayNames
    if (displayNames[username]) {
      updateElements(username);
      return;
    }
    try {
      let cache = await getCache();
      const serverCache = cache[location.hostname] || {};
      let entry = serverCache[username];

      if (entry) {
        displayNames[username] = entry.displayName;
        updateElements(username);
        return;
      }

      // Request the lock from the background service.
      const lockResponse = await chrome.runtime.sendMessage({
        type: "acquireLock",
        origin: location.hostname,
        username: username
      });

      if (lockResponse.acquired) {
        // We have the lock—fetch the GitHub profile page.
        const profileUrl = `https://${location.hostname}/${username}`;
        const response = await fetch(profileUrl);
        if (!response.ok) {
          throw new Error("HTTP error " + response.status);
        }
        const html = await response.text();

        // Parse the HTML using a DOMParser.
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');
        const el = doc.querySelector('.vcard-fullname');
        let displayName = el ? el.textContent.trim() : username;

        // Tell the background to update the cache and release the lock.
        await chrome.runtime.sendMessage({
          type: "releaseLock",
          origin: location.hostname,
          username: username,
          displayName: displayName
        });

        displayNames[username] = displayName;
        updateElements(username);
      } else {
        // Another content script is already fetching this profile.
        // Poll until the cache is updated.
        const maxAttempts = 10;
        let attempt = 0;
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        while (attempt < maxAttempts) {
          await wait(500);
          let cache = await getCache();
          const serverCache = cache[location.hostname] || {};
          let entry = serverCache[username];
          if (entry) {
            displayNames[username] = entry.displayName;
            updateElements(username);
            return;
          }
          attempt++;
        }
        // Fallback if we still haven't received a display name.
        displayNames[username] = username;
        updateElements(username);
      }
    } catch (err) {
      console.error("Error fetching display name for @" + username, err);
      displayNames[username] = username;
      updateElements(username);
    }
  }

  // ------------------------------
  // DOM Processing Functions
  // ------------------------------

// Function to update the element directly
function updateElementDirectly(element, username, displayName) {
  let changed = false;
  // For text elements (h3, span, etc.), update text nodes
  if (element.tagName === 'H3' || element.tagName === 'SPAN' || element.tagName === 'DIV') {
    // updateTextNodes returns true if it made a change
    changed = updateTextNodes(element, username, displayName);
  }
  // For images, update the alt attribute
  if (element.tagName === 'IMG') {
    if (element.alt === username || element.alt === `@${username}`) {
      element.alt = displayName;
      changed = true;
    }
  }
  // For elements with aria-label
  if (element.hasAttribute('aria-label')) {
    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel === username || ariaLabel === `@${username}`) {
      element.setAttribute('aria-label', displayName);
      changed = true;
    }
  }
  return changed;
}

// Function to process project elements using avatar images as anchors
function processProjectElements(root) {
  if (!(root instanceof Element)) return; // Ensure root is an Element

  // Find all avatar images - these are our anchors for finding usernames
  // Using multiple possible selectors for compatibility
  const avatarSelectors = [
    'img[data-testid="github-avatar"]',
    'img[data-component="Avatar"]',
    'img.Avatar',
    'img.avatar',
    'img[alt]:is([src*="avatars.githubusercontent.com"], [src*="/avatars/"])'
  ];
  
  let avatarImages = [];
  
  // Check if root itself is an avatar
  avatarSelectors.forEach(selector => {
    if (root.matches && root.matches(selector)) {
      avatarImages.push(root);
    }
  });
  
  // Find all avatar images in descendants
  avatarSelectors.forEach(selector => {
    avatarImages.push(...Array.from(root.querySelectorAll(selector)));
  });
  
  // Deduplicate
  avatarImages = Array.from(new Set(avatarImages));
  
  avatarImages.forEach(img => {
    // Skip if already processed
    if (img.hasAttribute(PROCESSED_MARKER)) return;
    
    // Get username from the alt attribute
    let username = img.alt ? img.alt.trim() : '';
    
    // Skip invalid usernames
    if (!username || username === '' || username === 'Copilot' || username.includes('[bot]')) {
      return;
    }
    
    // Remove @ prefix if present
    if (username.startsWith('@')) {
      username = username.substring(1);
    }
    
    // Find the container element that includes both the avatar and the username text
    // Walk up the DOM tree to find a reasonable container
    let container = img.parentElement;
    let maxLevels = 5; // Don't go too far up
    let level = 0;
    
    while (container && level < maxLevels) {
      // Look for a container that seems to contain the user info
      // Check if this container has text content that includes the username
      const textElements = container.querySelectorAll('h1, h2, h3, h4, h5, h6, span, div');
      let foundUsernameElement = null;
      
      for (const elem of textElements) {
        // Check if this element contains just the username (not as part of larger text)
        const text = elem.textContent.trim();
        if (text === username || text === `@${username}`) {
          foundUsernameElement = elem;
          break;
        }
      }
      
      if (foundUsernameElement) {
        // We found the username element near the avatar
        // Now process both the avatar and the username element
        
        // Process the avatar
        if (displayNames[username]) {
          img.alt = displayNames[username];
          img.setAttribute(PROCESSED_MARKER, 'true');
        } else {
          registerElement(username, (displayName) => {
            img.alt = displayName;
            img.setAttribute(PROCESSED_MARKER, 'true');
          });
        }
        
        // Process the username text element
        if (!foundUsernameElement.hasAttribute(PROCESSED_MARKER)) {
          if (displayNames[username]) {
            const updated = updateElementDirectly(foundUsernameElement, username, displayNames[username]);
            if (updated) {
              foundUsernameElement.setAttribute(PROCESSED_MARKER, 'true');
            }
          } else {
            registerElement(username, () => {
              const updated = updateElementDirectly(foundUsernameElement, username, displayNames[username]);
              if (updated) {
                foundUsernameElement.setAttribute(PROCESSED_MARKER, 'true');
              }
            });
          }
        }
        
        // Fetch the display name if we don't have it yet
        if (!displayNames[username]) {
          fetchDisplayName(username);
        }
        
        break; // Stop looking for containers
      }
      
      container = container.parentElement;
      level++;
    }
    
    // Even if we didn't find a text element, still update the avatar alt text
    if (!container || level >= maxLevels) {
      if (displayNames[username]) {
        img.alt = displayNames[username];
        img.setAttribute(PROCESSED_MARKER, 'true');
      } else {
        registerElement(username, (displayName) => {
          img.alt = displayName;
          img.setAttribute(PROCESSED_MARKER, 'true');
        });
        fetchDisplayName(username);
      }
    }
  });
  
  // Also process any standalone username references that might not have avatars
  // This is a fallback for edge cases
  processStandaloneUsernames(root);
}

// Fallback function to process usernames that might not have associated avatars
function processStandaloneUsernames(root) {
  if (!(root instanceof Element)) return;
  
  // Look for elements that might contain usernames but weren't caught by avatar processing
  // Be more conservative here to avoid false positives
  const selector = 'a[href^="/"]:not([href*="/"])[href]:not([' + PROCESSED_MARKER + '])';
  let links = [];
  
  if (root.matches && root.matches(selector)) {
    links.push(root);
  }
  links.push(...Array.from(root.querySelectorAll(selector)));
  
  links.forEach(link => {
    const href = link.getAttribute('href');
    const match = href.match(/^\/([^\/?]+)\/?$/);
    if (match) {
      const username = match[1];
      
      // Skip org links and bot accounts
      if (username.includes('[bot]') || link.href.includes('/orgs/')) {
        return;
      }
      
      // Check if the link text is the username
      const linkText = link.textContent.trim();
      if (linkText === username || linkText === `@${username}`) {
        if (displayNames[username]) {
          const updated = updateTextNodes(link, username, displayNames[username]);
          if (updated) {
            link.setAttribute(PROCESSED_MARKER, 'true');
          }
        } else {
          registerElement(username, () => {
            const updated = updateTextNodes(link, username, displayNames[username]);
            if (updated) {
              link.setAttribute(PROCESSED_MARKER, 'true');
            }
          });
          fetchDisplayName(username);
        }
      }
    }
  });
}

  /**
   * Processes anchor tags that have a data-hovercard-url starting with "/users/", or
   * have a hovercard-link-click attribute.
   * For each such anchor:
   * - If its content is solely a <span class="AppHeader-context-item-label">, skip it.
   * - Otherwise, register a callback so that once the display name is available, every text node within the anchor
   *   that contains the username (or "@username") is updated to the display name.
   */
  function processAnchorsByHovercard(root) {
    if (!(root instanceof Element)) return; // Ensure root is an Element

    const selector = 'a[data-hovercard-url^="/users/"], a[data-octo-click="hovercard-link-click"]';
    let elementsToProcess = [];

    if (root.matches(selector)) {
      elementsToProcess.push(root);
    }
    // Add descendants, ensuring not to add duplicates if root itself was captured by querySelectorAll from a higher level
    // However, PROCESSED_MARKER handles actual duplicate processing effectively.
    elementsToProcess.push(...Array.from(root.querySelectorAll(selector)));

    // If root itself matches and is also found by querySelectorAll (e.g. if root is child of itself, which is not possible)
    // a simple Set could deduplicate: elementsToProcess = Array.from(new Set(elementsToProcess));
    // But given PROCESSED_MARKER, explicit deduplication here is likely not critical.

    elementsToProcess.forEach((anchor) => {
      if (anchor.hasAttribute(PROCESSED_MARKER)) return;

      // Exception: if the anchor's entire content is a single span with the specified class and text, skip processing.
      if (anchor.children.length === 1) {
        const child = anchor.children[0];
        if (
          child.tagName === "SPAN" &&
          child.classList.contains("AppHeader-context-item-label")
        ) {
          return;
        }
      }

      // Extract the username.
      const username = getUsername(anchor);
      if (!username) return;

      // If the display name is already available, update immediately; otherwise, fetch it.
      if (displayNames[username]) {
        const updated = updateTextNodes(anchor, username, displayNames[username]);
        if (updated) {
          anchor.setAttribute(PROCESSED_MARKER, 'true');
        }
      } else {
        registerElement(username, (displayName) => {
          const updated = updateTextNodes(anchor, username, displayName);
          if (updated) {
            anchor.setAttribute(PROCESSED_MARKER, 'true');
          }
        });
        fetchDisplayName(username);
      }
    });
  }

  // Get the username from the anchor tag, preferring the data-hovercard-url to the href.
  function getUsername(anchor) {
    const hover = anchor.getAttribute("data-hovercard-url");
    const href = anchor.getAttribute("href");
    if (hover) {
      const match = hover.match(/^\/users\/((?!.*%5Bbot%5D)[^\/?]+)/);
      if (match) return match[1];
    }
    else if (href) {
      const match = href.match(/^\/((?!orgs\/)(?!.*%5Bbot%5D)[^\/?]+)\/?$/);
      if (match) return match[1];
    }
    return;
  }

  // Initial processing.
  processAnchorsByHovercard(document.body);
  processProjectElements(document.body);

  // Set up a MutationObserver to handle new elements.
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          processAnchorsByHovercard(node);
          processProjectElements(node);
        }
      });
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });
})();
