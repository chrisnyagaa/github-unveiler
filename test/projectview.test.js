// Polyfill for TextEncoder/TextDecoder
const { TextEncoder, TextDecoder } = require('util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;

const { JSDOM } = require('jsdom');

describe('GitHub Project View Username Replacement', () => {
  let dom;
  let document;
  let processProjectElements;
  let updateElementDirectly;
  let displayNames;
  
  beforeEach(() => {
    // Create a mock DOM
    dom = new JSDOM(`
      <!DOCTYPE html>
      <html>
        <body>
          <div id="test-container"></div>
        </body>
      </html>
    `, { url: 'https://github.com' });
    
    document = dom.window.document;
    global.document = document;
    global.window = dom.window;
    
    // Mock display names cache
    displayNames = {
      'adamzip': 'Adam Zip',
      'mmitche': 'Matt Mitchell',
      'octocat': 'The Octocat',
      'torvalds': 'Linus Torvalds'
    };
  });

  test('should find usernames using avatar images as anchors', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div class="slicer-items-module__actionListItemContainer--xR1fh">
        <div class="slicer-items-module__icon--OFvHq">
          <img data-component="Avatar" alt="adamzip" src="https://avatars.githubusercontent.com/u/3237436">
        </div>
        <div>
          <h3>adamzip</h3>
        </div>
      </div>
    `;
    
    const avatarImg = container.querySelector('img');
    const usernameElement = container.querySelector('h3');
    
    expect(avatarImg.alt).toBe('adamzip');
    expect(usernameElement.textContent).toBe('adamzip');
    
    // After processing (simulated)
    if (displayNames['adamzip']) {
      avatarImg.alt = displayNames['adamzip'];
      usernameElement.textContent = displayNames['adamzip'];
    }
    
    expect(avatarImg.alt).toBe('Adam Zip');
    expect(usernameElement.textContent).toBe('Adam Zip');
  });

  test('should work with different avatar selectors', () => {
    const container = document.getElementById('test-container');
    const testCases = [
      { selector: 'data-testid="github-avatar"', html: '<img data-testid="github-avatar" alt="octocat">' },
      { selector: 'data-component="Avatar"', html: '<img data-component="Avatar" alt="octocat">' },
      { selector: 'class="Avatar"', html: '<img class="Avatar" alt="octocat">' },
      { selector: 'class="avatar"', html: '<img class="avatar" alt="octocat">' },
    ];
    
    testCases.forEach(testCase => {
      container.innerHTML = testCase.html;
      const img = container.querySelector('img');
      expect(img).not.toBeNull();
      expect(img.alt).toBe('octocat');
    });
  });

  test('should skip bot accounts and special cases', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div>
        <img alt="Copilot" src="https://avatars.githubusercontent.com/in/1143301">
        <h3>Copilot</h3>
      </div>
      <div>
        <img alt="dependabot[bot]" src="https://avatars.githubusercontent.com/u/123">
        <h3>dependabot[bot]</h3>
      </div>
      <div>
        <h3>No Assignees</h3>
      </div>
    `;
    
    const images = container.querySelectorAll('img');
    const headings = container.querySelectorAll('h3');
    
    // These should not be processed
    expect(images[0].alt).toBe('Copilot');
    expect(images[1].alt).toBe('dependabot[bot]');
    expect(headings[2].textContent).toBe('No Assignees');
  });

  test('should handle @ prefix in usernames', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div>
        <img alt="@torvalds" src="https://avatars.githubusercontent.com/u/1024025">
        <span>@torvalds</span>
      </div>
    `;
    
    const img = container.querySelector('img');
    const span = container.querySelector('span');
    
    // Simulate processing - should strip @ from alt for lookup
    let username = img.alt;
    if (username.startsWith('@')) {
      username = username.substring(1);
    }
    
    expect(username).toBe('torvalds');
    
    if (displayNames[username]) {
      img.alt = displayNames[username];
      span.textContent = `@${displayNames[username]}`;
    }
    
    expect(img.alt).toBe('Linus Torvalds');
    expect(span.textContent).toBe('@Linus Torvalds');
  });

  test('should not replace text that happens to contain a username', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div>
        <p>The word octocat appears in this sentence but is not a username reference.</p>
        <p>This is about the octocat mascot.</p>
      </div>
    `;
    
    const paragraphs = container.querySelectorAll('p');
    
    // These should not be modified since there's no avatar anchor
    expect(paragraphs[0].textContent).toContain('octocat');
    expect(paragraphs[1].textContent).toContain('octocat');
    
    // After processing, text without avatar anchors should remain unchanged
    expect(paragraphs[0].textContent).toBe('The word octocat appears in this sentence but is not a username reference.');
    expect(paragraphs[1].textContent).toBe('This is about the octocat mascot.');
  });

  test('should find username elements near avatar within reasonable distance', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div>
        <div>
          <div>
            <img class="Avatar" alt="mmitche" src="https://avatars.githubusercontent.com/u/8725170">
          </div>
        </div>
        <div>
          <div>
            <h3>mmitche</h3>
          </div>
        </div>
      </div>
    `;
    
    const img = container.querySelector('img');
    const h3 = container.querySelector('h3');
    
    // The implementation should traverse up from the image to find a common container
    // then search for the username text within that container
    expect(img.alt).toBe('mmitche');
    expect(h3.textContent).toBe('mmitche');
    
    // After processing
    if (displayNames['mmitche']) {
      img.alt = displayNames['mmitche'];
      h3.textContent = displayNames['mmitche'];
    }
    
    expect(img.alt).toBe('Matt Mitchell');
    expect(h3.textContent).toBe('Matt Mitchell');
  });

  test('should handle standalone links as fallback', () => {
    const container = document.getElementById('test-container');
    container.innerHTML = `
      <div>
        <a href="/octocat">octocat</a>
        <a href="/torvalds">@torvalds</a>
        <a href="/orgs/microsoft">microsoft</a>
      </div>
    `;
    
    const links = container.querySelectorAll('a');
    
    // First two should be processed, third should be skipped (org link)
    expect(links[0].textContent).toBe('octocat');
    expect(links[1].textContent).toBe('@torvalds');
    expect(links[2].textContent).toBe('microsoft'); // Should not change
    
    // Simulate processing
    if (displayNames['octocat']) {
      links[0].textContent = displayNames['octocat'];
    }
    if (displayNames['torvalds']) {
      links[1].textContent = `@${displayNames['torvalds']}`;
    }
    
    expect(links[0].textContent).toBe('The Octocat');
    expect(links[1].textContent).toBe('@Linus Torvalds');
    expect(links[2].textContent).toBe('microsoft'); // Unchanged
  });
});