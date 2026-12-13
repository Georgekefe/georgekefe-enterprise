
import admin from "firebase-admin";

function getDatabase() {
  if (!admin.apps.length) {
    const serviceAccount = JSON.parse(
      process.env.FIREBASE_SERVICE_ACCOUNT
    );

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }

  return admin.firestore();
}

export const handler = async (event) => {
  const headers = {
    "Content-Type": "text/html; charset=utf-8"
  };

  try {
    const reference =
      event.queryStringParameters?.reference;

    if (!reference) {
      return {
        statusCode: 400,
        headers,
        body: "<h2>Payment reference is missing.</h2>"
      };
    }

    if (
      !process.env.PAYSTACK_SECRET_KEY ||
      !process.env.FIREBASE_SERVICE_ACCOUNT
    ) {
      throw new Error("Payment service is not configured.");
    }

    const response = await fetch(
      "https://api.paystack.co/transaction/verify/" +
      encodeURIComponent(reference),
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`
        }
      }
    );

    let result;

try {
  result = await response.json();
} catch {
  throw new Error("Paystack response could not be read. Payment requires checking.");
}

    if (
      !response.ok ||
      !result.status ||
      result.data?.reference !== reference
    ) {
      return {
        statusCode: 400,
        headers,
        body: "<h2>Payment verification could not be completed.</h2><p>Please contact Georgekefe Enterprise.</p>"
      };
    }

    const database = getDatabase();

    const snapshot = await database
      .collection("orders")
      .where("paymentReference", "==", reference)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return {
        statusCode: 404,
        headers,
        body: "<h2>Order not found.</h2><p>Please contact Georgekefe Enterprise.</p>"
      };
    }

    const orderRef = snapshot.docs[0].ref;
    const order = snapshot.docs[0].data();
    const paystackStatus = result.data.status;

    if (order.paymentMethod !== "paystack") {
  throw new Error("This order is not available for payment verification.");
    }

    if (["failed", "abandoned"].includes(paystackStatus)) {
      await database.runTransaction(async (transaction) => {
        const latest = await transaction.get(orderRef);

        if (!latest.exists) return;

        const current = latest.data();

        if (
          current.paymentReference === reference &&
          ["pending", "initializing"].includes(current.paymentStatus) &&
          current.paymentMethod === "paystack"
        ) {
          transaction.update(orderRef, {
            paymentStatus: "unpaid",
            paymentReference: admin.firestore.FieldValue.delete(),
            paymentAmount: admin.firestore.FieldValue.delete(),
            paymentCurrency: admin.firestore.FieldValue.delete(),
            paymentLockToken: admin.firestore.FieldValue.delete(),
            paymentStartedAt: admin.firestore.FieldValue.delete()
          });
        }
      });

      return {
        statusCode: 400,
        headers,
        body: "<h2>Payment was not successful.</h2><p>You may return to the shop and try again.</p><p><a href='https://georgekefe-enterprise.netlify.app/'>Return to Shop</a></p>"
      };
    }

    if (paystackStatus !== "success") {
      return {
        statusCode: 400,
        headers,
        body: "<h2>Payment is not yet confirmed.</h2><p>Please wait and contact Georgekefe Enterprise if necessary. Do not pay again yet.</p>"
      };
    }

    const verifiedAmount = Number(result.data.amount);
    const expectedAmount = Math.round(
      Number(order.paymentAmount) * 100
    );

    if (
      result.data.currency !== "NGN" ||
      !Number.isFinite(expectedAmount) ||
      expectedAmount <= 0 ||
      verifiedAmount !== expectedAmount ||
      String(result.data.customer?.email || "").trim().toLowerCase() !==
        String(order.email || "").trim().toLowerCase()
    ) {
      throw new Error("Payment details do not match the order.");
    }
    
await database.runTransaction(async (transaction) => {
  const latest = await transaction.get(orderRef);

  if (!latest.exists) {
    throw new Error("Order no longer exists.");
  }

  const current = latest.data();

  if (
  current.paymentReference !== reference ||
  current.paymentMethod !== "paystack"
) {
  throw new Error("Payment attempt no longer matches this order.");
  }

  // Prevent duplicate stock deduction.
  if (current.paymentStatus === "paid") {
    return;
  }

  if (
    !["pending", "initializing"].includes(current.paymentStatus)
  ) {
    throw new Error("Payment attempt is not valid.");
  }

  const items = current.items;

  let stockIsValid =
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= 30;

  const productIds = stockIsValid
    ? items.map(item => item.productId)
    : [];

  if (
    stockIsValid &&
    (
      productIds.some(id => typeof id !== "string" || !id.trim()) ||
      new Set(productIds).size !== productIds.length
    )
  ) {
    stockIsValid = false;
  }

  let productRefs = [];
  let productSnapshots = [];

  if (stockIsValid) {
    for (const item of items) {
      if (
        !Number.isInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 100
      ) {
        stockIsValid = false;
        break;
      }

      productRefs.push(
        database.collection("products").doc(item.productId)
      );
    }
  }

  // Read every product before making any transaction writes.
  if (stockIsValid) {
    productSnapshots = await transaction.getAll(...productRefs);

    stockIsValid = productSnapshots.every((snapshot, index) => {
      if (!snapshot.exists) return false;

      const stock = Number(snapshot.data().qty);
      return (
        Number.isInteger(stock) &&
        stock >= items[index].quantity
      );
    });
  }

  if (stockIsValid) {
    productSnapshots.forEach((snapshot, index) => {
      const product = snapshot.data();

      transaction.update(productRefs[index], {
        qty: Number(product.qty) - items[index].quantity
      });
    });
  }

  transaction.update(orderRef, {
    paymentStatus: "paid",
    paymentVerifiedAt: Date.now(),
    paymentLockToken: admin.firestore.FieldValue.delete(),
    stockDeductionStatus: stockIsValid
      ? "deducted"
      : "review_required"
  });
});
    
    return {
      statusCode: 200,
      headers,
      body: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>Payment Confirmation</title>
        </head>
        <body style="font-family:Arial,sans-serif;text-align:center;padding:40px 15px;">
          <h2>Payment Successful!</h2>
          <p>Your payment has been verified by Paystack.</p>
          <p>Georgekefe Enterprise thanks you for your order.</p>
          <p>You can now return to the shop.</p>
          <a href="https://georgekefe-enterprise.netlify.app/">
            Return to Shop
          </a>
        </body>
        </html>
      `
    };

  } catch (error) {
    console.error("Payment verification error:", error);

    return {
      statusCode: 500,
      headers,
      body: "<h2>We could not verify your payment.</h2><p>Please contact Georgekefe Enterprise before attempting to pay again.</p>"
    };
  }
};
          
