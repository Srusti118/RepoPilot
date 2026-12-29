/** A bug report as a user would write it, shared by the triage, ranking and Developer Mode tests. */
export const BUG = {
  title: "Checkout crashes when cart is empty",
  body: `When I click **Pay** with nothing in the cart the page crashes.

### Steps to reproduce
1. Open /cart
2. Remove all items
3. Click Pay

### Expected behavior
A message saying the cart is empty.

### Actual behavior
White screen, console shows \`TypeError: items.reduce is not a function\` in CheckoutForm.tsx`,
};

/** A unified diff as GitHub returns it, with a leftover `console.log` and `debugger`. */
export const PATCH = `@@ -10,4 +10,6 @@ export function total(items) {
   let sum = 0;
-  for (const i of items) sum += i;
+  for (const i of items) sum += i.price;
+  console.log("total", sum);
+  debugger;
   return sum;
 }
\\ No newline at end of file`;
