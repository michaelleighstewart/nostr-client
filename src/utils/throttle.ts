const MAX_CONCURRENT_REQUESTS = 4; // Set the maximum number of concurrent requests
const requestQueue: (() => Promise<void>)[] = [];
let activeRequests = 0;

const processQueue = () => {
  while (requestQueue.length > 0 && activeRequests < MAX_CONCURRENT_REQUESTS) {
    const request = requestQueue.shift()!;
    activeRequests++;
    request().finally(() => {
      activeRequests--;
      processQueue();
    });
  }
};

/** Resolves with the request's result once it has had its turn. */
export const throttleRequest = <T>(request: () => Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    requestQueue.push(() => request().then(resolve, reject));
    processQueue();
  });
