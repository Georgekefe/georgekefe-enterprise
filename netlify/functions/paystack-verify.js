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

    if (!process.env.PAYSTACK_SECRET_KEY ||
        !process.env.FIREBASE_SERVICE_ACCOUNT) {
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

    const result = await response.json();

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

if (result.data?.status !== "success") {
  if (["failed", "abandoned"].includes(result.data?.status)) {
    const database = getDatabase();

    const failedOrder = await database
      .collection("orders")
      .where("paymentReference", "==", reference)
      .limit(1)
      .get();

    if (!failedOrder.empty) {
      const orderRef = failedOrder.docs[0].ref;

      await database.runTransaction(async (transaction) => {
        const latest = await transaction.get(orderRef);

        if (!latest.exists) return;

        const current = latest.data();

        if (
          current.paymentStatus === "pending" &&
          current.paymentReference === reference &&
          current.paymentMethod === "paystack" &&
          current.status === "Pending"
        ) {
          transaction.update(orderRef, {
            paymentStatus: "unpaid"
          });
        }
      });
    }
  }

  return {
    statusCode: 400,
    headers,
    body: "<h2>Payment was not successful.</h2><p>You may return to the shop and try again.</p>"
  };
}
    {
  return {
    statusCode: 400,
    headers,
    body: "<h2>Payment was not confirmed.</h2><p>Please contact Georgekefe Enterprise.</p>"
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

    const orderDoc = snapshot.docs[0];
    const order = orderDoc.data();
   if (order.paymentMethod !== "paystack") {
  throw new Error("This order was not placed for Paystack payment.");
}

if (order.status !== "Pending") {
  throw new Error("This order is no longer pending.");
}

if (
  order.paymentStatus !== "pending" &&
  order.paymentStatus !== "paid"
) {
  throw new Error("No valid payment attempt exists for this order.");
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
  const latest = await transaction.get(orderDoc.ref);

  if (!latest.exists) {
    throw new Error("Order no longer exists.");
  }

  const current = latest.data();

  if (current.paymentStatus === "paid") {
    return;
  }

  if (
    current.paymentStatus !== "pending" ||
    current.paymentReference !== reference ||
    current.paymentMethod !== "paystack" ||
    current.status !== "Pending"
  ) {
    throw new Error("Payment attempt no longer matches this order.");
  }

  transaction.update(orderDoc.ref, {
    paymentStatus: "paid",
    paymentVerifiedAt: Date.now()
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
