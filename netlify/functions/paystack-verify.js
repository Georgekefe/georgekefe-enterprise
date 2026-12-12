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

    if (!response.ok || !result.status ||
        result.data?.status !== "success") {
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

    const verifiedAmount = Number(result.data.amount);
    const expectedAmount = Math.round(
      Number(order.paymentAmount) * 100
    );

    if (
      result.data.currency !== "NGN" ||
      verifiedAmount !== expectedAmount
    ) {
      throw new Error("Payment amount or currency does not match.");
    }

    if (order.paymentStatus !== "paid") {
      await orderDoc.ref.update({
        paymentStatus: "paid",
        paymentVerifiedAt: Date.now()
      });
    }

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
