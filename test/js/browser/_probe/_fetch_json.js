async url => {
  // Fetch one URL from the page and report status + parsed JSON body.
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
};
